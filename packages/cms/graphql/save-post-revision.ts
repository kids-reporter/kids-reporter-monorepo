import type { Prisma } from '@prisma/client'
import { GraphQLError } from 'graphql'

import { canUpdatePost } from '../lists/post'
import type { Context } from '../types'
import { sameDraftValue } from './draft-revision'
import { mergePostChanges } from './merge-post-changes'
import {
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

async function lockPostForRevision(tx: Context, postId: number) {
  await tx.prisma.$queryRaw`
    SELECT "id" FROM "Post" WHERE "id" = ${postId} FOR UPDATE
  `

  return tx.prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: { ...postRevisionSelect, revision: true },
  })
}

async function recordPostRevision(
  tx: Context,
  postId: number,
  previous: VersionedSnapshot,
  actorId: number
) {
  const { revision, ...current } = previous
  const { revision: nextRevision, ...snapshot } = await tx.prisma.post.update({
    where: { id: postId },
    data: { revision: { increment: 1 } },
    select: { ...postRevisionSelect, revision: true },
  })

  if (revision === 1) {
    await tx.prisma.postRevision.createMany({
      data: { postId, revision, snapshot: current },
      skipDuplicates: true,
    })
  }
  await tx.prisma.postRevision.create({
    data: { postId, revision: nextRevision, actorId, snapshot },
  })

  return nextRevision
}

async function readRevisionSnapshot(
  tx: Context,
  postId: number,
  baseRevision: number,
  post: VersionedSnapshot
): Promise<Partial<Snapshot>> {
  const { revision, ...current } = post
  const baseline =
    baseRevision === revision
      ? current
      : (
          await tx.prisma.postRevision.findUnique({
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

async function postRevisionConflict(
  tx: Context,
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
    const metadata = (await tx.graphql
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
      `待確認的欄位：${pending.join('、')}。請另開同一篇文章確認最新版，並將修改帶到新版儲存。`
    )
  } else {
    messages.push('也可以另開同一篇文章查看最新版。')
  }
  return new GraphQLError(messages.join(''), {
    extensions: {
      code: 'POST_REVISION_CONFLICT',
      currentRevision: revision,
      fields,
      fieldsToReview,
    },
  })
}

async function mergePostRevision(
  tx: Context,
  postId: number,
  baseRevision: number,
  post: VersionedSnapshot,
  submittedChanges: Record<string, unknown>,
  fieldBaseRevisions: PostFieldRevisions
) {
  const baseline = await readRevisionSnapshot(tx, postId, baseRevision, post)
  const reviewedConflicts: string[] = []
  for (const [key, revision] of Object.entries(fieldBaseRevisions)) {
    const field = key as PostRevisionField
    const reviewed = await readRevisionSnapshot(tx, postId, revision, post)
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

export async function saveVersionedPostUpdate(
  context: Context,
  postId: number,
  {
    baseRevision,
    fieldBaseRevisions,
    changes: submittedChanges,
  }: {
    baseRevision: number
    fieldBaseRevisions: PostFieldRevisions
    changes: Record<string, unknown>
  },
  update: (tx: Context, changes: Record<string, unknown>) => unknown
) {
  const session = requirePostEditor(context)
  return context.transaction(async (tx) => {
    const current = await lockPostForRevision(tx, postId)
    if (
      Object.entries(fieldBaseRevisions).some(
        ([field, revision]) =>
          revision > current.revision || !Object.hasOwn(submittedChanges, field)
      )
    ) {
      throw new GraphQLError('請重新確認欄位版本後再儲存')
    }
    let changes = submittedChanges
    if (current.revision !== baseRevision) {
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
            tx,
            postId,
            baseRevision,
            current,
            draftChanges,
            fieldBaseRevisions
          )
        : { changes: {}, conflicts: [] }
      if (merged.conflicts.length > 0 || fieldsToReview.length > 0) {
        throw await postRevisionConflict(
          tx,
          current.revision,
          merged.conflicts,
          fieldsToReview
        )
      }
      changes = merged.changes
      if (Object.keys(changes).length === 0) {
        return tx.db.Post.findOne({ where: { id: String(postId) } })
      }
    }

    const updated = await update(tx, changes)
    if (!updated || typeof updated !== 'object') {
      throw new GraphQLError('無法儲存文章')
    }
    const revision = await recordPostRevision(
      tx,
      postId,
      current,
      Number(session.itemId)
    )
    return { ...updated, revision }
  })
}
