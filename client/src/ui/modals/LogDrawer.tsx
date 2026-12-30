/// <reference types="vite/client" />
import { useMemo, useState } from 'react'
import { zh } from '../common/labels'
import { abilityBook, type Rule } from '../common/abilityBook'
import { RuleText } from '../common/RuleText'
import type { GameView } from '../../protocol/types'
import { downloadTextFile, exportLogText, recordMatchSnapshot } from '../../runtime/matchArchive'
import { useInteractionStore } from '../../stores/interaction'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { Modal, send } from '../common/Controls'
import { ReplayModal } from './ReplayModal'

// The drawer mounts only while open. Record authoritative player views even
// between visits, never the director's delayed frames or a spectator/GM view.
const unsubscribe = useAuthoritativeStore.subscribe(({ gameView }, previous) => {
  if (gameView?.me && gameView !== previous.gameView) recordMatchSnapshot(gameView)
})
if (import.meta.hot) import.meta.hot.dispose(unsubscribe)

const filters = [
  { label: '全部', pattern: null },
  { label: '战斗', pattern: /战斗|遭遇|宣战|迎战|攻击|反击|响应|伤害|命中|闪避|防御|击杀|退场|撤退|撤离/ },
  { label: '移动侦查', pattern: /移动|侦查|侦察|探查|追击|逃离|转移|抵达|前往|→/ },
  { label: '能力', pattern: /能力|技能|宝具|发动|触发|被动|冷却|使用【|秘钥|连锁/ },
  { label: '灵基据点', pattern: /灵基|据点/ },
  { label: '留言', pattern: /留言|主持人回复/ },
]
const roundHeader = /第\s*[\d一二三四五六七八九十百]+\s*回合|战斗结束|战斗轮/

/** 战报的一行：能力名点一下，效果就展开在这行下面 */
function Line({ text, book }: { text: string; book: Map<string, Rule> }) {
  const [open, setOpen] = useState<string>()
  const rule = open === undefined ? undefined : book.get(open)
  return (
    <div className="report">
      {text.split(/【([^】]+)】/).map((part, i) =>
        i % 2 === 0 ? part : book.has(part) ? (
          <button type="button" key={i} className="rule-link" aria-expanded={open === part}
            onClick={() => setOpen(open === part ? undefined : part)}>
            【{part}】
          </button>
        ) : '【' + part + '】',
      )}
      {rule && <p className="rule-text"><RuleText text={rule.body} /></p>}
    </div>
  )
}
function Note() {
  const local = useAuthoritativeStore((s) => s.mode === 'local')
  const [text, set] = useState('')
  return (
    <form
      className="row note"
      onSubmit={async (e) => {
        e.preventDefault()
        if (text.trim() && (await send({ type: 'note', text: text.trim() }))) set('')
      }}
    >
      <input
        aria-label="留言"
        maxLength={300}
        placeholder={local ? '单人对局没有 GM，留言只记进战报' : '给 GM 留言，别的组看不到'}
        value={text}
        onChange={(e) => set(e.target.value)}
      />
      <button disabled={!text.trim()}>留言</button>
    </form>
  )
}
export function LogDrawer({ v, close }: { v: GameView; close?: () => void }) {
  const [filter, setFilter] = useState(filters[0])
  const [query, setQuery] = useState('')
  const [newest, setNewest] = useState(true)
  const [replay, setReplay] = useState(false)
  const entries = useMemo(() => (v.log ?? []).map((l) => zh(l.text)), [v.log])
  const keyword = query.trim().toLowerCase()
  const results = entries.filter((text) =>
    (!filter.pattern || filter.pattern.test(text)) && text.toLowerCase().includes(keyword))
  if (newest) results.reverse()
  const dismiss = close ?? (() => useInteractionStore.getState().setLogOpen(false))
  return (
    <Modal title="战报" side blocking close={dismiss}>
      {v.me && <Note />}
      <div className="log-filters" role="group" aria-label="战报分类"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
        {filters.map((item) => (
          <button key={item.label} aria-pressed={item === filter} onClick={() => setFilter(item)}>
            {item.label}
          </button>
        ))}
      </div>
      <div className="row">
        <input type="search" aria-label="搜索战报" placeholder="搜索战报" style={{ flex: 1 }}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="badge" role="status">匹配 {results.length} 条</span>
        <button onClick={() => setNewest(!newest)}>{newest ? '倒序' : '正序'}</button>
      </div>
      <div className="row">
        <button style={{ flex: 1 }} onClick={() => setReplay(true)}>对局回放与战绩</button>
        <button disabled={!entries.length} onClick={() => downloadTextFile(`${v.name || v.id}-战报.txt`, exportLogText(v))}>
          导出战报
        </button>
      </div>
      {results.length ? results.map((text, i) => roundHeader.test(text) ? (
        <div className="report log-round" key={i} style={{
          color: 'var(--gold)', borderLeft: '2px solid var(--brass)', background: 'var(--deep)', padding: '7px 10px',
        }}>
          <strong>{text}</strong>
        </div>
      ) : <Line key={text + i} text={text} book={abilityBook(v)} />) : (
        <div className="row">
          <p role="status">{entries.length ? '没有匹配的战报。' : '暂无战报。'}</p>
          {entries.length ? (
            <button onClick={() => { setFilter(filters[0]); setQuery('') }}>清除筛选</button>
          ) : <button onClick={dismiss}>返回对局</button>}
        </div>
      )}
      {replay && <ReplayModal currentView={v} close={() => setReplay(false)} />}
    </Modal>
  )
}
