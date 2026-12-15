import type { Prisma } from '@prisma/client'
import { GraphQLError } from 'graphql'

import { canUpdatePost } from '../lists/post'
import type { Context } from '../types'
import { sameDraftValue } from './draft-revision'
import { mergePostChanges } from './merge-post-changes'
import {
  checkLatestPostRevisionLabel,
  compareSavedFieldLabel,
  type PostFieldRevisions,
  type PostRevisionField,
  postRevisionFields,
  postRevisionSelect,
} from './post-revision-fields'

type Snapshot = Prisma.PostGetPayload<{ select: typeof postRevisionSelect }>
type VersionedSnapshot = Snapshot & { revision: number }

function requirePostEditor(context: Context) {
  const session = context.session
  if (!session || !canUpdatePost({ session })) {
    throw new GraphQLError('你沒有編輯這篇文章的權限')
  }
  return session
}

// Lock the post before reading its revision so another versioned save must wait.
async function lockPostForRevision(txContext: Context, postId: number) {
  await txContext.prisma.$queryRaw`
    SELECT "id" FROM "Post" WHERE "id" = ${postId} FOR UPDATE
  `

  return txContext.prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: { ...postRevisionSelect, revision: true, updatedAt: true },
  })
}

// After the update, advance the revision and store its snapshot in the same transaction.
// On the first versioned save, also keep the old snapshot for editors who opened revision 1.
async function recordPostRevision(
  txContext: Context,
  postId: number,
  previous: VersionedSnapshot,
  actorId: number
) {
  const { revision, ...current } = previous
  const { revision: nextRevision, ...snapshot } =
    await txContext.prisma.post.update({
      where: { id: postId },
      data: { revision: { increment: 1 } },
      select: { ...postRevisionSelect, revision: true },
    })

  if (revision === 1) {
    await txContext.prisma.postRevision.createMany({
      data: { postId, revision, snapshot: current },
      skipDuplicates: true,
    })
  }
  await txContext.prisma.postRevision.create({
    data: { postId, revision: nextRevision, actorId, snapshot },
  })

  return nextRevision
}

// Read the current revision from the locked post and older revisions from history.
async function readRevisionSnapshot(
  txContext: Context,
  postId: number,
  baseRevision: number,
  post: VersionedSnapshot
): Promise<Partial<Snapshot>> {
  const { revision, ...current } = post
  const baseline =
    baseRevision === revision
      ? current
      : (
          await txContext.prisma.postRevision.findUnique({
            where: { postId_revision: { postId, revision: baseRevision } },
            select: { snapshot: true },
          })
        )?.snapshot

  if (!baseline) {
    throw new GraphQLError(
      '找不到開稿版本。草稿仍保留，請另開同一篇文章確認最新版。'
    )
  }

  return baseline as Partial<Snapshot>
}

// Build a conflict error that tells editors how to proceed with their draft.
// fields contains confirmed conflicts for brief and content. fieldsToReview lists
// submitted fields that require manual comparison, such as title.
async function postRevisionConflict(
  txContext: Context,
  revision: number,
  fields: string[],
  fieldsToReview: string[]
) {
  const messages = ['文章已有新版，草稿仍保留。']
  const conflictLabels = fields.map(
    (field) => postRevisionFields[field as PostRevisionField]?.label ?? field
  )
  if (conflictLabels.length > 0) {
    const buttons = conflictLabels
      .map((label) => `「${compareSavedFieldLabel(label)}」`)
      .join('、')
    messages.push(
      `${conflictLabels.join('、')}有衝突。請點選${buttons}，整理後再儲存。`
    )
  }
  if (fieldsToReview.length > 0) {
    const metadata = (await txContext.graphql
      .run({
        query:
          '{ keystone { adminMeta { list(key: "Post") { fields { path label } } } } }',
      })
      .catch(() => null)) as {
      keystone?: {
        adminMeta?: { list?: { fields: { path: string; label: string }[] } }
      }
    } | null
    const labels = new Map(
      metadata?.keystone?.adminMeta?.list?.fields.map(({ path, label }) => [
        path,
        label,
      ])
    )
    const pending = fieldsToReview.map((field) => labels.get(field) ?? field)
    messages.push(
      `待確認的欄位：${pending.join('、')}。也可以另開同一篇文章查看最新版。`
    )
  }
  messages.push(
    `若要以這次的修改覆寫，請點側欄的「${checkLatestPostRevisionLabel}」後確認。`
  )
  return new GraphQLError(messages.join(''), {
    extensions: {
      code: 'POST_REVISION_CONFLICT',
      currentRevision: revision,
      fields,
      fieldsToReview,
    },
  })
}

// An editor who opened revision 12 can review content from revision 13, apply a
// merge, and save again without reloading the form. With fieldBaseRevisions,
// the save compares content against revision 13 while keeping revision 12 for
// unreviewed fields. If content changed again after revision 13, require another review.
async function mergePostRevision(
  txContext: Context,
  postId: number,
  baseRevision: number,
  post: VersionedSnapshot,
  submittedChanges: Record<string, unknown>,
  fieldBaseRevisions: PostFieldRevisions
) {
  const baseline = await readRevisionSnapshot(
    txContext,
    postId,
    baseRevision,
    post
  )
  const reviewedConflicts: string[] = []
  for (const [key, revision] of Object.entries(fieldBaseRevisions)) {
    const field = key as PostRevisionField
    const reviewed = await readRevisionSnapshot(
      txContext,
      postId,
      revision,
      post
    )
    if (reviewed[field] === undefined) {
      throw new GraphQLError('版本缺少欄位快照，請重新開啟文章')
    }
    Object.assign(baseline, { [field]: reviewed[field] })
    if (!sameDraftValue(reviewed[field], post[field])) {
      reviewedConflicts.push(field)
    }
  }

  if (
    Object.keys(submittedChanges).some(
      (field) => !Object.hasOwn(baseline, field)
    )
  ) {
    throw new GraphQLError('開稿版本缺少欄位快照，請重新開啟文章')
  }
  const { changes, conflicts } = mergePostChanges(
    baseline,
    post,
    JSON.parse(JSON.stringify(submittedChanges))
  )
  return {
    changes,
    conflicts: [
      ...new Set([
        ...reviewedConflicts,
        ...conflicts.map(({ field }) => field),
      ]),
    ],
  }
}

// Lock, check, update, and record a snapshot in one transaction.
// If the post advanced from revision 12 to 13, compare submitted brief and content
// edits against revision 12. Other submitted fields require manual review.
export async function saveVersionedPostUpdate(
  context: Context,
  postId: number,
  {
    baseRevision,
    fieldBaseRevisions,
    forceSave,
    changes: submittedChanges,
  }: {
    baseRevision: number
    fieldBaseRevisions: PostFieldRevisions
    forceSave?: { revision: number; updatedAt: Date | null } | null
    changes: Record<string, unknown>
  },
  update: (txContext: Context, changes: Record<string, unknown>) => unknown
) {
  const session = requirePostEditor(context)
  return context.transaction(async (txContext) => {
    const { updatedAt, ...current } = await lockPostForRevision(
      txContext,
      postId
    )
    if (
      Object.entries(fieldBaseRevisions).some(
        ([field, revision]) =>
          revision > current.revision || !Object.hasOwn(submittedChanges, field)
      )
    ) {
      throw new GraphQLError('請重新確認欄位版本後再儲存')
    }
    let changes = submittedChanges
    if (forceSave) {
      if (
        current.revision !== forceSave.revision ||
        updatedAt?.getTime() !== forceSave.updatedAt?.getTime()
      ) {
        throw new GraphQLError(
          `文章在你確認後又有更新，草稿仍保留。請再點一次「${checkLatestPostRevisionLabel}」確認。`,
          {
            extensions: {
              code: 'POST_REVISION_CONFLICT',
              currentRevision: current.revision,
            },
          }
        )
      }
      if (Object.keys(submittedChanges).length === 0) {
        throw new GraphQLError('沒有可強制儲存的修改')
      }
    } else if (current.revision !== baseRevision) {
      const fieldsToReview = Object.keys(changes).filter(
        (field) => !Object.hasOwn(postRevisionFields, field)
      )
      const draftChanges = Object.fromEntries(
        Object.entries(changes).filter(([field]) =>
          Object.hasOwn(postRevisionFields, field)
        )
      )
      const merged = Object.keys(draftChanges).length
        ? await mergePostRevision(
            txContext,
            postId,
            baseRevision,
            current,
            draftChanges,
            fieldBaseRevisions
          )
        : { changes: {}, conflicts: [] }
      if (merged.conflicts.length > 0 || fieldsToReview.length > 0) {
        throw await postRevisionConflict(
          txContext,
          current.revision,
          merged.conflicts,
          fieldsToReview
        )
      }
      changes = merged.changes
      if (Object.keys(changes).length === 0) {
        return txContext.db.Post.findOne({ where: { id: String(postId) } })
      }
    }

    const updated = await update(txContext, changes)
    if (!updated || typeof updated !== 'object') {
      throw new GraphQLError('無法儲存文章')
    }
    const revision = await recordPostRevision(
      txContext,
      postId,
      current,
      Number(session.itemId)
    )
    return { ...updated, revision }
  })
}
