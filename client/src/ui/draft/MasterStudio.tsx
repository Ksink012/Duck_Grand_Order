import { useEffect, useState } from 'react'
import { getEngines } from '../../runtime/engineBridge'
import { zh } from '../common/labels'
import { FeedbackButton } from '../common/FeedbackButton'
import { CardExportModal } from './CardExportModal'
import { masterName, syncNow, useMasters } from './masters'
import { slotSummary, styleName, UsurperBuilder } from './UsurperBuilder'
import { abilitiesOf, attrLevel, blankUsurper, type UsurperDraft } from './usurper'

export function MasterSummary({ u }: { u: UsurperDraft }) {
  const { R } = getEngines()
  const abilities = abilitiesOf(u)
  return (
    <section className="usurper-card">
      <h3>{masterName(u)}</h3>
      <p>{u.arch} · 战术风格 {styleName(u)}</p>
      <dl className="build-stats">
        {R.usurperAttrs.attrs.map(({ k, d, v, max }: { k: string; d: string; v: number[]; max: number }) => (
          <div key={k}><dt>{zh(d)}</dt><dd>{v[attrLevel(u, k, max)]}</dd></div>
        ))}
      </dl>
      <p className="dr-people">{slotSummary(u).map(([name, n]) => <span key={name}>{name}<b>×{n}</b></span>)}</p>
      <p>已写 {abilities.filter((a) => a.text).length} / {abilities.length} 项能力</p>
    </section>
  )
}

function SavedWhere() {
  const { owner, sync } = useMasters()
  return (
    <small role="status">
      {!owner ? '还没登录，只存在这台设备上；登录后会自动归到账号'
        : { idle: `已存进账号「${owner}」`, saving: '正在存…', failed: '暂时没存进账号，会自动再试', full: '账号里的御主卡满了，删掉几张才能再存' }[sync]}
    </small>
  )
}

/** 御主建卡：独立的一页，从大厅或组队时打开，和轮抓互不相干 */
export function MasterStudio({ close }: { close: () => void }) {
  const { list, active, select, add, update, remove } = useMasters()
  // 打开时取最新的，关掉时马上存
  useEffect(() => {
    void syncNow()
    return () => void syncNow()
  }, [])
  const [exporting, setExporting] = useState(false)
  const card = list.find((c) => c.id === active)
  const u = card?.u ?? blankUsurper()
  return (
    <div className="dr studio" role="region" aria-label="御主建卡">
      <header className="dr-top">
        <button type="button" onClick={close}>返回</button>
        <strong>御主建卡</strong>
        <span className="spacer" />
        <button type="button" onClick={() => setExporting(true)}>预览 / 导出</button>
        <button type="button" className="primary" onClick={close}>完成</button>
        <FeedbackButton />
      </header>
      <div className="dr-scroll">
        <div className="dr-inner">
          <nav className="master-tabs" aria-label="我的御主">
            {list.map((c) => (
              <button type="button" key={c.id} aria-pressed={c.id === active} onClick={() => select(c.id)}>
                <b>{masterName(c.u)}</b><span>{c.u.arch}</span>
              </button>
            ))}
            {!!list.length && <button type="button" className="add" onClick={() => add()}>＋ 新建</button>}
          </nav>
          <div className="dr-split build-split">
            <UsurperBuilder u={u} onChange={(next) => (card ? update(card.id, next) : add(next))} />
            <aside className="dr-side">
              <MasterSummary u={u} />
              {card && (
                <div className="master-tools">
                  <button type="button" onClick={() => add({ ...structuredClone(card.u), name: [card.u.name, '副本'].filter(Boolean).join(' ') })}>复制一张</button>
                  <button type="button" onClick={() => {
                    if (window.confirm(`删除「${masterName(card.u)}」？删除后找不回来。`)) remove(card.id)
                  }}>删除这张</button>
                </div>
              )}
              <SavedWhere />
            </aside>
          </div>
        </div>
      </div>
      <CardExportModal open={exporting} onClose={() => setExporting(false)} usurperBuild={u} initialTab="card" />
    </div>
  )
}
