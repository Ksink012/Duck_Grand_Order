import { useEffect, useState } from 'react'
import { listStyles, type PlayerStyle, type StyleChart } from '../../runtime/playStyle'
import { Modal, run } from '../common/Controls'
import { StyleHex, StylePair } from '../common/StyleCharts'

function Small({ name, chart }: { name: string; chart: StyleChart }) {
  return (
    <span>
      <strong data-none={!chart.ok || undefined}><small>{name}</small>{chart.ok ? chart.title : '次数不够'}</strong>
      <StyleHex name={name} chart={chart} small />
    </span>
  )
}

/** GM 看每个账号的风格，点开看大图 */
export function StylePanel({ gmKey }: { gmKey: string }) {
  const [data, setData] = useState<{ people: PlayerStyle[]; rest: number }>()
  const [open, setOpen] = useState<PlayerStyle | null>(null)
  const reload = () => run(async () => setData(await listStyles(gmKey)))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void reload() }, [gmKey])
  return (
    <>
      <div className="row">
        <h2>玩家风格</h2>
        <span className="spacer" />
        <button onClick={reload}>刷新</button>
      </div>
      {data && !data.people.length && <p>还没有账号打过对局或轮抓。</p>}
      <div className="style-list">
        {data?.people.map((p) => (
          <button key={p.name} onClick={() => setOpen(p)}>
            <b>{p.name}</b>
            <Small name="战斗" chart={p.battle} />
            <Small name="轮抓" chart={p.draft} />
          </button>
        ))}
      </div>
      {!!data?.people.length && data.rest > 0 && <p>另外 {data.rest} 个账号还没有记录。</p>}
      {open && <Modal title={open.name} close={() => setOpen(null)}><StylePair battle={open.battle} draft={open.draft} /></Modal>}
    </>
  )
}
