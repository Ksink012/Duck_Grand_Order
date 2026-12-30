import { Modal } from '../common/Controls'

const shortcuts = {
  战斗操作: [
    ['1–9', '从左到右选牌，再按同一数字出牌'],
    ['Enter', '用所选牌攻击或响应，无牌可响应时承受攻击'],
    ['Q / Tab', '切换从者与御主手牌。聚焦按钮时，Tab 移到下一项'],
    ['E', '结束本组行动'],
    ['Esc', '取消拖牌或清空选牌'],
    ['空格', '有连锁优先权时让过，否则可跳过战斗动画'],
    ['双击 / 上拖', '双击手牌出牌，或向上拖到目标处松开'],
  ],
  地图操作: [
    ['单击地点', '选择落点、移动或侦查目标，再点一次确认'],
    ['Enter', '确认落点或行动，准备阶段确认就绪'],
    ['Esc', '取消落点选择或当前行动计划'],
    ['拖动 / 滚轮', '平移地图 / 以指针位置为中心缩放'],
    ['空格', '聚焦己方位置'],
    ['0', '恢复地图视角'],
  ],
  全局界面: [
    ['L', '打开或关闭战报'],
    ['?', '查看操作与快捷键'],
    ['Esc', '关闭可退出的弹窗'],
  ],
}

export function ShortcutHelpModal({ close }: { close: () => void }) {
  return (
    <Modal title="操作与快捷键" close={close}>
      <div className="shortcut-grid">
        {Object.entries(shortcuts).map(([title, items]) => (
          <section className="stack" key={title}>
            <h3>{title}</h3>
            {items.map(([key, action]) => (
              <div className="row" key={key}>
                <kbd className="badge">{key}</kbd>
                <span>{action}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
      <small>输入文字或使用下拉框时，游戏快捷键暂停。</small>
    </Modal>
  )
}
