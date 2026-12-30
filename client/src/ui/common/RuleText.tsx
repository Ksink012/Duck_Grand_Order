import { zh } from './labels'

/** 规则正文：把 [标签]、<消耗>、【名称】 标亮，长说明也能一眼找到重点 */
export function RuleText({ text }: { text?: string }) {
  return zh(text)
    .split(/(\[[^\]]+\]|<[^<>]+>|【[^】]+】)/)
    .map((part, i) =>
      i % 2 ? (
        <b key={i} className={part[0] === '<' ? 'cost' : part[0] === '[' ? 'tag' : 'ref'}>
          {part[0] === '<' ? part.slice(1, -1) : part}
        </b>
      ) : (
        part
      ),
    )
}
