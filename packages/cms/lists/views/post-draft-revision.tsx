import type { JSONValue } from '@keystone-6/core/types'
import type { RawDraftContentBlock, RawDraftContentState } from 'draft-js'
import { Fragment, memo, useMemo, useState } from 'react'

import {
  draftBlockData,
  getDraftDocument,
  sameDraftValue,
  sameJsonValue,
} from '../../graphql/draft-revision'

// 一組配對依序放入已儲存版本和草稿的項目。
// 比較 ABC 和 AXBC 時，['A', 'A'] 表示兩邊的 A 配對，
// [undefined, 'X'] 表示草稿新增 X。若草稿是 AC，['B', undefined] 表示刪除 B。
type Pair<T> = [T | undefined, T | undefined]

// table[i][j] 是左邊前 i 項和右邊前 j 項的最長共同子序列（LCS）長度。
// 比較 ABC 和 AXBC 時，table[2][3] 比較 AB 和 AXB。兩邊的最後一個字都是 B，
// 所以在左上格 table[1][2]（A 和 AX 的 LCS 長度 1）加 1，得到 2。
// table[1][2] 比較 A 和 AX，最後一個字 A 和 X 不同。
// 上方 table[0][2] 比較空字串和 AX，長度是 0。左方 table[1][1] 比較 A 和 A，長度是 1。
// 取較大的 1 填入 table[1][2]。
// 第 0 列和第 0 欄代表其中一邊取 0 項，例如空字串和 AXB 的 table[0][3] 是 0。
// 可開啟 ../../docs/lcs-diff.html，逐步查看這個例子的填表與回溯。
function buildLcsTable<T>(
  left: readonly T[],
  right: readonly T[],
  same: (a: T, b: T) => boolean
) {
  const table = Array.from({ length: left.length + 1 }, () =>
    new Array<number>(right.length + 1).fill(0)
  )
  for (let i = 1; i <= left.length; i++) {
    for (let j = 1; j <= right.length; j++) {
      table[i][j] = same(left[i - 1], right[j - 1])
        ? table[i - 1][j - 1] + 1
        : Math.max(table[i - 1][j], table[i][j - 1])
    }
  }
  return table
}

// 比較 ABC 和 AXBC 時，從右下角 (3, 4) 開始，各往左上一格配對 C、B。
// 到 (1, 2) 時，剩下 A 和 AX。上方 table[0][2] 是 0，左方 table[1][1] 是 1。
// 往左只會移除草稿側的 X，剩下的 A 和 A 仍可配對，所以把 X 記為新增，
// 再往左上配對 A。反轉後得到 A、+X、B、C。
function backtrackAlignment<T>(
  left: readonly T[],
  right: readonly T[],
  same: (a: T, b: T) => boolean,
  table: number[][]
): Pair<T>[] {
  const pairs: Pair<T>[] = []
  let i = left.length
  let j = right.length
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && same(left[i - 1], right[j - 1])) {
      pairs.push([left[--i], right[--j]])
    } else if (j === 0 || (i > 0 && table[i - 1][j] > table[i][j - 1])) {
      pairs.push([left[--i], undefined])
    } else {
      // 比較 A 和 B 時，上方與左方都是 0。同分時往左，先記下新增 B，
      // 再記下剩下的 A 為刪除。反轉後依序顯示 -A、+B。
      pairs.push([undefined, right[--j]])
    }
  }
  return pairs.reverse()
}

// same 決定左右兩項能否配對。
// 比較段落時，p1: 原文和 p1: 改過的原文因為 block key 相同，會先配在一起。
// 比較文字時，ABC 和 AXBC 裡的 A 因為字元相同而配對，X 則標為新增。
function align<T>(
  left: readonly T[],
  right: readonly T[],
  same: (a: T, b: T) => boolean
): Pair<T>[] {
  if ((left.length + 1) * (right.length + 1) > 250_000) {
    // 左右各 500 項需要 501 × 501 格，超過 250,000 格的上限。
    // 為了限制比對成本，跳過填表，將已儲存側全部標為刪除、草稿側全部標為新增。
    return [
      ...left.map((entry): Pair<T> => [entry, undefined]),
      ...right.map((entry): Pair<T> => [undefined, entry]),
    ]
  }
  return backtrackAlignment(left, right, same, buildLcsTable(left, right, same))
}

const segmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-TW', { granularity: 'grapheme' })
    : undefined

// Intl.Segmenter 會把 '👩‍👧甲' 切成 ['👩‍👧', '甲']，讓 diff 整組比對 emoji。
// 若環境沒有這個 API，Array.from 會依 Unicode 碼點切成 ['👩', '\u200D', '👧', '甲']。
function characters(text: string) {
  return segmenter
    ? Array.from(segmenter.segment(text), ({ segment }) => segment)
    : Array.from(text)
}

// 比較 AC 和 AXYC 時，草稿依序得到未變更的 A、新增的 X 和 Y、未變更的 C。
// X 和 Y 相鄰，且 changed 都是 true，所以會合成同一段新增文字 XY。
function textDifference(saved: string, draft: string) {
  const left: { text: string; changed: boolean }[] = []
  const right: { text: string; changed: boolean }[] = []
  if (saved === draft) {
    return {
      left: [{ text: saved, changed: false }],
      right: [{ text: draft, changed: false }],
    }
  }
  for (const [before, after] of align(
    characters(saved),
    characters(draft),
    (a, b) => a === b
  )) {
    for (const [parts, char, changed] of [
      [left, before, after === undefined],
      [right, after, before === undefined],
    ] as const) {
      if (char === undefined) continue
      const last = parts.at(-1)
      if (last?.changed === changed) last.text += char
      else parts.push({ text: char, changed })
    }
  }
  return { left, right }
}

const atomicLabels: Record<string, string> = {
  BLOCKQUOTE: '引文',
  DIVIDER: '分隔線',
  IMAGE: '圖片',
  IMAGE_LINK: '圖片連結',
  SLIDESHOW: '輪播',
  EMBEDDEDCODE: '嵌入內容',
  INFOBOX: '資訊框',
  NEWS_READING: '讀報',
}

// 如果 atomic block 的 entityRanges[0].key 是 0，就從 entityMap[0] 讀取類型。
// IMAGE_LINK 顯示為「圖片連結」。查不到對應名稱時，顯示「內容區塊」。
function atomicLabel(
  block: RawDraftContentBlock,
  document: RawDraftContentState
) {
  const type = document.entityMap[block.entityRanges[0]?.key]?.type
  return Object.hasOwn(atomicLabels, type) ? atomicLabels[type] : '內容區塊'
}

const emptyDraft: RawDraftContentState = { blocks: [], entityMap: {} }

// 已儲存的第三段是 p1「活動上午十點開始。」。在段首按 Enter，再在前面輸入
// 「請提早到場。」時，Draft.js 可能把舊 key 留給前一段，讓草稿變成
// p1「請提早到場。」、p2「活動上午十點開始。」。
// 依 key 配對會把已儲存的 p1「活動上午十點開始。」配給草稿的 p1「請提早到場。」，
// 並把草稿的 p2「活動上午十點開始。」視為新增。
// 若下一列只有草稿的 p2，且文字和區塊資料都與已儲存的 p1 相同，
// 就把已儲存的 p1 改配給草稿的 p2，讓草稿的 p1「請提早到場。」顯示為新增。
// 若在「活動上午」後切段，草稿的 p2「十點開始。」與已儲存的 p1 文字不同，
// 會沿用依 key 的配對。
function alignDraftBlocks(
  saved: RawDraftContentState,
  draft: RawDraftContentState
) {
  const pairs = align(saved.blocks, draft.blocks, (a, b) => a.key === b.key)
  for (let index = 0; index + 1 < pairs.length; index++) {
    const [before, after] = pairs[index]
    const [nextBefore, nextAfter] = pairs[index + 1]
    if (
      before?.text &&
      after &&
      !nextBefore &&
      nextAfter &&
      before.type !== 'atomic' &&
      after.type !== 'atomic' &&
      before.text !== after.text &&
      before.text === nextAfter.text &&
      sameJsonValue(
        draftBlockData(before, saved),
        draftBlockData(nextAfter, draft)
      )
    ) {
      pairs[index] = [undefined, after]
      pairs[index + 1] = [before, nextAfter]
    }
  }
  return pairs
}

type BlockData = ReturnType<typeof draftBlockData>

// 「開放報名」變成「已開放報名」時，「報名」的連結往後移一個字。
// 此時只比對連結資料。若網址等資料相同，就只標記新增的「已」。
function entitySummary(
  ranges: BlockData['metadata']['entityRanges'],
  compareRanges: boolean
) {
  return compareRanges ? ranges : ranges.map(({ entity }) => entity)
}

// 正文相同時會比較格式套用的位置。例如兩版都寫「開放報名」，
// 粗體從「報名」移到「開放」時，會提示文字格式有變更。
// 正文改成「已開放報名」時，只比較用了哪些格式。「報名」仍是粗體，
// 就只標記新增的「已」。如果也移除整段唯一的粗體，就會提示格式變更。
function styleSummary(
  styles: BlockData['inlineStyleRanges'],
  compareRanges: boolean
) {
  return compareRanges
    ? styles
    : [...new Set(styles.map(({ style }) => style))].sort()
}

// 決定 diff 每一列上方的提示。只有一側有段落或區塊時，標示「新增」或「刪除」。
// 兩側都存在且任一側是 atomic block 時，整個區塊一起比對，有差異就提示「獨立區塊有變更」。
// 例如圖片連結更換網址、輪播更換圖片，左右欄仍各顯示區塊名稱。
// 一般段落改成標題並更換行內連結的網址時，同時提示段落類型與行內資料有變更。
function draftBlockNotice(
  before: RawDraftContentBlock | undefined,
  after: RawDraftContentBlock | undefined,
  saved: RawDraftContentState,
  draft: RawDraftContentState
): string | undefined {
  if (!before) return '新增'
  if (!after) return '刪除'

  const beforeData = draftBlockData(before, saved)
  const afterData = draftBlockData(after, draft)
  if (before.type === 'atomic' || after.type === 'atomic') {
    return before.text !== after.text || !sameJsonValue(beforeData, afterData)
      ? '獨立區塊有變更'
      : undefined
  }

  const notices = new Set<string>()
  if (before.type !== after.type) notices.add('段落類型')
  if (before.depth !== after.depth || !sameJsonValue(before.data, after.data)) {
    notices.add('段落資料')
  }

  const compareRanges = before.text === after.text
  if (
    !sameJsonValue(
      styleSummary(beforeData.inlineStyleRanges, compareRanges),
      styleSummary(afterData.inlineStyleRanges, compareRanges)
    )
  ) {
    notices.add('文字格式')
  }
  if (
    !sameJsonValue(
      entitySummary(beforeData.metadata.entityRanges, compareRanges),
      entitySummary(afterData.metadata.entityRanges, compareRanges)
    )
  ) {
    notices.add('連結／註解／索引／錨點等資料')
  }
  return notices.size ? `${[...notices].join('、')}有變更` : undefined
}

// 取出要做逐字 diff 的文字。去掉畫面看不見的零寬空白後，'甲\u200b乙' 會以 '甲乙' 比較。
// 所有 atomic block 都回傳空字串。畫面另顯示區塊名稱（例如「圖片」或「輪播」），
// 區塊資料有沒有變更則由 draftBlockNotice 判斷。
function visibleText(block: RawDraftContentBlock | undefined) {
  return block && block.type !== 'atomic'
    ? block.text.replaceAll('\u200b', '')
    : ''
}

// 把已儲存版本與草稿的段落排成雙欄。文字增刪標在欄內，其他變更提示在列上方。
// 例如「開放報名」改成「已開放報名」，且「報名」的網址也更換時，
// 草稿欄標出新增的「已」，列上方顯示「連結／註解／索引／錨點等資料有變更」。
export const DraftComparison = memo(function DraftComparison({
  saved,
  draft,
  revision,
}: {
  saved: JSONValue
  draft: JSONValue
  revision: number
}) {
  const [showContext, setShowContext] = useState(false)
  const savedDocument = saved === null ? emptyDraft : getDraftDocument(saved)
  const draftDocument = draft === null ? emptyDraft : getDraftDocument(draft)
  const rows = useMemo(() => {
    if (!savedDocument || !draftDocument) return []
    if (sameDraftValue(saved, draft)) return []
    return alignDraftBlocks(savedDocument, draftDocument).map(
      ([before, after]) => {
        const savedText = visibleText(before)
        const draftText = visibleText(after)
        const textChanged = savedText !== draftText
        const notice = draftBlockNotice(
          before,
          after,
          savedDocument,
          draftDocument
        )
        return {
          before,
          after,
          savedText,
          draftText,
          notice,
          changed: textChanged || Boolean(notice),
          showDiffBackground: textChanged || !before || !after,
        }
      }
    )
  }, [saved, draft, savedDocument, draftDocument])

  if (!savedDocument || !draftDocument) {
    return <p>這份內容的格式無法逐段比較。你仍可用下方編輯器整理草稿。</p>
  }
  if (!rows.some((row) => row.changed)) {
    return <p>已儲存版本與草稿沒有差異。</p>
  }

  const columns = {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: 12,
  }

  return (
    <section aria-label="版本差異" style={{ display: 'grid', gap: 16 }}>
      <div style={columns}>
        <strong>目前已儲存（第 {revision} 版）</strong>
        <strong>我的草稿</strong>
      </div>
      {rows.map((row, index) => {
        const {
          before,
          after,
          savedText,
          draftText,
          notice,
          changed,
          showDiffBackground,
        } = row
        if (!changed && !showContext) return null
        const { left, right } = textDifference(savedText, draftText)
        return (
          <div key={index} style={{ display: 'grid', gap: 6 }}>
            {notice && <small>{notice}</small>}
            <div style={columns}>
              {[
                {
                  block: before,
                  document: savedDocument,
                  pieces: left,
                  insertion: false,
                },
                {
                  block: after,
                  document: draftDocument,
                  pieces: right,
                  insertion: true,
                },
              ].map(({ block, document, pieces, insertion }) => {
                const Highlight = insertion ? 'ins' : 'del'
                const background = insertion ? '#dafbe1' : '#ffebe9'
                return (
                  <div
                    key={String(insertion)}
                    style={{
                      padding: 12,
                      minWidth: 0,
                      overflowWrap: 'anywhere',
                      whiteSpace: 'pre-wrap',
                      background:
                        showDiffBackground && block ? background : '#f6f8fa',
                    }}
                  >
                    {block?.type === 'atomic' ? (
                      <strong>{atomicLabel(block, document)}</strong>
                    ) : (
                      pieces.map(({ text, changed: changedText }, piece) =>
                        changedText ? (
                          <Highlight key={piece} style={{ fontWeight: 700 }}>
                            {text}
                          </Highlight>
                        ) : (
                          <Fragment key={piece}>{text}</Fragment>
                        )
                      )
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
      {rows.some((row) => !row.changed) && (
        <button
          type="button"
          onClick={() => setShowContext((current) => !current)}
        >
          {showContext ? '收起未變更段落' : '顯示未變更段落'}
        </button>
      )}
    </section>
  )
})
