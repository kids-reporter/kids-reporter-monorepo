import type { RawDraftContentBlock, RawDraftContentState } from 'draft-js'

// Check the Draft.js structure needed for comparison, including block text and entity ranges.
export function getDraftDocument(
  value: unknown
): RawDraftContentState | undefined {
  if (
    !value ||
    typeof value !== 'object' ||
    !('blocks' in value) ||
    !('entityMap' in value)
  ) {
    return
  }
  if (
    Array.isArray(value.blocks) &&
    value.entityMap &&
    typeof value.entityMap === 'object' &&
    value.blocks.every(
      (block) =>
        typeof block?.key === 'string' &&
        typeof block.type === 'string' &&
        typeof block.text === 'string' &&
        Array.isArray(block.inlineStyleRanges) &&
        Array.isArray(block.entityRanges) &&
        block.entityRanges.every(
          (range: RawDraftContentBlock['entityRanges'][number]) =>
            Number.isInteger(range?.key)
        )
    )
  ) {
    return value as RawDraftContentState
  }
  return undefined
}

// Resolve entity keys so links with different keys can be compared by URL and range.
export function draftBlockData(
  block: RawDraftContentBlock,
  document: RawDraftContentState
) {
  return {
    inlineStyleRanges: block.inlineStyleRanges,
    metadata: {
      type: block.type,
      depth: block.depth,
      data: block.data,
      entityRanges: block.entityRanges.map(({ offset, length, key }) => ({
        offset,
        length,
        entity: document.entityMap[key] ?? null,
      })),
    },
  }
}

// Ignore object key order, but preserve array order, such as the order of paragraphs.
export function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((entry, index) => sameJsonValue(entry, right[index]))
    )
  }
  if (
    !left ||
    !right ||
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    Array.isArray(right)
  ) {
    return false
  }
  const entries = Object.entries(left)
  return (
    entries.length === Object.keys(right).length &&
    entries.every(
      ([key, value]) =>
        Object.hasOwn(right, key) &&
        sameJsonValue(value, (right as Record<string, unknown>)[key])
    )
  )
}

// Treat the editor's single empty paragraph as empty content.
// Keep text and formatting data for other blocks.
function comparableDraft(document: RawDraftContentState) {
  const [block] = document.blocks
  if (
    document.blocks.length === 1 &&
    block.type === 'unstyled' &&
    !block.text &&
    !block.entityRanges.length &&
    !block.inlineStyleRanges.length &&
    !Object.keys(block.data ?? {}).length
  ) {
    return []
  }
  return document.blocks.map((block) => ({
    text: block.text,
    ...draftBlockData(block, document),
  }))
}

// Compare Draft.js content without block or entity keys, treating null as empty content.
// If either non-null value is unrecognized, compare the raw JSON.
export function sameDraftValue(left: unknown, right: unknown) {
  if (left === right) return true
  const leftDocument = getDraftDocument(left)
  const rightDocument = getDraftDocument(right)
  if ((!leftDocument && left !== null) || (!rightDocument && right !== null)) {
    return sameJsonValue(left, right)
  }
  return sameJsonValue(
    leftDocument ? comparableDraft(leftDocument) : [],
    rightDocument ? comparableDraft(rightDocument) : []
  )
}
