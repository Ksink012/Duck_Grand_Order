import { useState } from 'react'
import { zh } from '../common/labels'
import type { AskView, CardView, GameView } from '../../protocol/types'
import { toggle, unitName } from '../common/uiHelpers'
import { RuleText } from '../common/RuleText'
import { Modal, Cards, send } from '../common/Controls'
export function AskModal({ v, ask: a }: { v: GameView; ask: AskView }) {
  const [picked, set] = useState<string[]>([])
  const form: [string, string, string][] | undefined = a.form
  const [vals, write] = useState(() => form?.map((f) => f[2] ?? '') ?? [])
  const [num, setNum] = useState(a.min ?? 0)
  const cards: (CardView | string)[] = a.cards ?? []
  const ids = cards.map((c) => (typeof c === 'string' ? c : c.id))
  const options =
    a.options?.map((o) => ({
      id: String(o.id ?? o.value ?? o.cardId ?? o.label),
      label: o.label,
      text: o.desc,
    })) ??
    (a.opts as [string, string][] | undefined)?.map(([id, label]) => ({
      id: String(id),
      label,
      text: a.infos?.[id]?.body,
    })) ??
    (a.kind === 'yn'
      ? [
          { id: 'yes', label: '是', text: '' },
          { id: 'no', label: '否', text: '' },
        ]
      : [])
  const number = a.kind === 'num' && !options.length
  const min = a.need ?? a.min ?? 1,
    max = a.need ?? a.max ?? (a.kind === 'multi' ? options.length : 1)
  const choose = (pick: string[]) => send({ type: 'choose', id: a.id, pick, vals: form ? vals : undefined })
  return (
    <Modal title={a.name} peek>
      <div>
        {unitName(v, a.unit)} · {zh(a.text || a.desc)}
      </div>
      {/* 对手的能力要我选：正文直接摆出来，不用再点开 */}
      {(a.orig || a.body) && (a.from !== undefined ? (
        <div className="ask-source">
          <b>{a.from ? unitName(v, a.from) + ' 的能力' : '别的组的能力'}</b>
          <p className="rule-text"><RuleText text={a.orig || a.body} /></p>
        </div>
      ) : (
        <details>
          <summary>查看技能原文</summary>
          <p className="rule-text"><RuleText text={a.orig || a.body} /></p>
        </details>
      ))}
      {form ? (
        form.map((f, i) => (
          <label key={i}>
            {f[1]}{' '}
            <input
              maxLength={40}
              value={vals[i]}
              onChange={(e) => write(vals.map((x, j) => (i === j ? e.target.value : x)))}
            />
          </label>
        ))
      ) : number ? (
        <label>
          选择数值{' '}
          <input
            type="number"
            min={a.min}
            max={a.max}
            value={num}
            onChange={(e) => setNum(e.target.valueAsNumber)}
          />
        </label>
      ) : options.length ? (
        <div className="ask-options">
          {options.map((o) => (
            <button
              key={o.id}
              aria-pressed={picked.includes(o.id)}
              disabled={max > 1 && !picked.includes(o.id) && picked.length >= max}
              onClick={() => (max === 1 ? choose([o.id]) : set(toggle(picked, o.id)))}
            >
              {zh(o.label)}
              {o.text && <p>{zh(o.text)}</p>}
            </button>
          ))}
        </div>
      ) : (
        <Cards
          v={{
            ...v,
            cards: {
              ...v.cards,
              ...Object.fromEntries(cards.flatMap((c) => (typeof c === 'string' ? [] : [[c.id, c]]))),
            },
          }}
          ids={ids}
          selected={picked}
          onChange={set}
          max={max}
        />
      )}
      <div className="row ask-footer">
        {(a.skip || a.optional || (min === 0 && !number)) && (
          <button onClick={() => choose([])}>跳过</button>
        )}
        {form ? (
          <button className="primary" onClick={() => choose(['_'])}>
            确定
          </button>
        ) : number ? (
          <button
            className="primary"
            disabled={!Number.isInteger(num) || num < (a.min ?? 0) || num > (a.max ?? Infinity)}
            onClick={() => choose([String(num)])}
          >
            确认数值
          </button>
        ) : (
          (!options.length || max > 1) && (
            <button
              className="primary"
              disabled={picked.length < min || picked.length > max}
              onClick={() => choose(picked)}
            >
              确认选择 · 已选 {picked.length}，需选 {min}
              {max !== min ? ' 至 ' + max : ''}
            </button>
          )
        )}
      </div>
    </Modal>
  )
}
