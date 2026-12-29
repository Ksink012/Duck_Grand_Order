import { zh } from '../common/labels'
import { colorLabel, kindLabel } from '../common/uiHelpers'

type Face = { name: string; color: string; kind?: string; dmg?: number | string; isResponse?: boolean }

export function CardFace({ name, color, kind, dmg, isResponse }: Face) {
  const strike = color === 'r' ? '猛击' : color === 'g' ? '迅击' : color === 'b' ? '技击' : '灵击'
  const type = kind && !['base', 'attack', 'card', 'response'].includes(kind) ? kindLabel(kind) : null
  return (
    <>
      <span className="card-band">
        {isResponse ? '响应 · ' : ''}
        {strike}
      </span>
      <span aria-hidden className="card-mark">
        {colorLabel(color).slice(0, 1) || '灵'}
      </span>
      <strong className={name.length > 8 ? 'long-name' : ''}>{zh(name)}</strong>
      <span className="card-foot">
        {type && <small>{type}</small>}
        {dmg != null && <span className="damage-seal">伤 {dmg}</span>}
      </span>
    </>
  )
}
