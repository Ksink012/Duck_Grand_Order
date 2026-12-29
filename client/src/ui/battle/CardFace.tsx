import { zh } from '../common/labels'
import { kindLabel } from '../common/uiHelpers'

type Face = { name: string; color: string; kind?: string; dmg?: number | string; isResponse?: boolean }

function suit(color: string) {
  switch (color) {
    case 'r':
      return { label: '猛击', path: 'M4 6 18 2l2 7-14 4zM12 12l3-1 3 10-3 1z' }
    case 'g':
      return { label: '迅击', path: 'M2 4h5l6 8-6 8H2l6-8zm9 0h5l6 8-6 8h-5l6-8z' }
    case 'b':
      return { label: '技击', path: 'M12 1 23 12 12 23 1 12zm0 4-7 7 7 7 7-7zm0 4 3 3-3 3-3-3z' }
    case 'none':
    case '':
      return { label: '灵击', path: 'M12 1Q13 11 23 12 13 13 12 23 11 13 1 12 11 11 12 1' }
    default:
      return {
        label: color === 'rainbow' ? '彩虹' : '灵击',
        path: 'M12 1 22 7v10l-10 6-10-6V7zm0 3-6 4 6 3 6-3zM5 10v6l6 4v-7zm14 0-6 3v7l6-4z',
      }
  }
}

export function CardFace({ name, color, kind, dmg, isResponse }: Face) {
  const { label, path } = suit(color || 'none')
  const type = kind && !['base', 'attack', 'card', 'response'].includes(kind) ? kindLabel(kind) : null
  return (
    <>
      <span className="card-band">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd">
          <path d={path} />
        </svg>
        {isResponse && '响应'}{label}
      </span>
      <strong className={name.length > 8 ? 'long-name' : ''}>{zh(name)}</strong>
      <span className="card-foot">
        {type && <small>{type}</small>}
        {dmg != null && <span className="damage-seal">伤 {dmg}</span>}
      </span>
    </>
  )
}
