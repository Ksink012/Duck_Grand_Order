import { useEffect, useMemo, useRef, useState } from 'react'
import type { SoloGameOptions, StageAPI } from '../../protocol/types'
import { getEngines, getMaps } from '../../runtime/engineBridge'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { useShortcut } from '../common/useShortcut'
import { FeedbackButton } from '../common/FeedbackButton'
import { useMapInset } from './useMapInset'

/** 单人开局前在地图上选落点。start 不传就是随机 */
export function LandingPicker({
  stage,
  opts,
  onStart,
  onBack,
}: {
  stage: StageAPI | null
  opts: SoloGameOptions
  onStart: (start?: string) => void
  onBack: () => void
}) {
  const busy = auth((s) => s.busy)
  const map = getMaps()[opts.mapId ?? 'chains']
  const [at, pick] = useState<string>()
  const dock = useRef<HTMLElement>(null)
  useMapInset(stage, dock)
  const ways: string[] = useMemo(() => (at ? getEngines().Gm!.waysOut(map.id, at) : []), [map, at])
  // 只有锁链打开时才走得通的另外说明
  const byChain = ways.filter(
    (to) =>
      !map.edges.some(
        (e) => e.type !== 'block' && ((e.a === at && e.b === to) || (e.type === 'two' && e.b === at && e.a === to)),
      ),
  )
  const always = ways.filter((to) => !byChain.includes(to))
  useEffect(() => {
    if (!stage) return
    stage.setMode('map')
    stage.syncMap(map, null, { move: map.nodes.map((n) => n.id), selected: at, landing: true })
  }, [stage, map, at])
  useEffect(() => {
    if (!stage || busy) return
    return stage.onNodeClick((node) => (node === at ? onStart(node) : pick(node)))
  }, [stage, at, busy, onStart])
  useShortcut((e) => {
    if (busy) return
    if (e.key === 'Escape') {
      e.preventDefault()
      if (at) pick(undefined)
      else onBack()
    } else if (e.key === 'Enter' && at) {
      e.preventDefault()
      onStart(at)
    }
  })
  return (
    <>
    <div className="row lobby-tools"><FeedbackButton /></div>
    <section className="map-dock landing panel" ref={dock} aria-label="选择落点">
      <small className="map-hint">点一下地点选中，再点一次就从那里开局 · 滚轮缩放 · 拖动平移</small>
      <div className="row">
        <h3>{at ?? '选择落点'}</h3>
        <span role="status">
          {!at
            ? map.name + ' · 其他组随机落在别处'
            : ways.length
              ? [
                  always.length && '可以走到 ' + always.join('、'),
                  byChain.length && '锁链打开时能到 ' + byChain.join('、'),
                ]
                  .filter(Boolean)
                  .join('；')
              : '这里没有出去的路，只能靠地点牌或能力离开'}
        </span>
        <span className="spacer" />
        <button disabled={busy} onClick={onBack}>
          返回
        </button>
        <button disabled={busy} onClick={() => onStart()}>
          随机落点
        </button>
        <button className="primary" disabled={!at || busy} onClick={() => onStart(at)}>
          {busy ? '筹备中…' : '从这里开局'}
        </button>
      </div>
    </section>
    </>
  )
}
