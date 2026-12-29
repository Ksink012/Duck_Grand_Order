/* 圣杯杀·时缝之战 素材解析器：把GM粘贴的文本解析成卡牌条目
 * 支持：角色文件（首行“角色（出处）”+ 技能/宝具 分段）、带编号文件（A051=技能 / B013=宝具）、
 *       地点分段文件（——深渊—— 作为地点标签）。
 */
(function (root) {
  const HR_RE = /[{｛]\s*高稀有度\s*[}｝]/;
  const HEAD_RE = /^\s*【([^】]+)】/;
  const SECTION_RE = /^\s*(技能|基础技能|宝具|礼装|连携技能?)\s*[:：]?\s*$/;
  const ID_RE = /^\s*([AB])(\d{0,4})\s*$/i;
  const LOC_RE = /^\s*[—\-]{2,}\s*(.+?)\s*[—\-]{2,}\s*$/;
  const CHAR_LINE_RE = /^\s*([^【\[\]{}｛｝<>]{1,40}?)\s*[（(]([^）)]{1,40})[）)]\s*$/;

  function splitCharSource(s) {
    s = (s || '').trim().replace(/^[—\-\s]+/, '').trim();
    if (!s) return { character: '', source: '' };
    const m = s.match(/^(.*?)\s*[（(]([^）)]*)[）)]\s*$/);
    if (m) return { character: m[1].trim(), source: m[2].trim() };
    return { character: s, source: '' };
  }

  function guessType(text) {
    // 没有分段信息时的兜底：标注了[卡牌X]的仍可能是技能；只能保守地默认“技能”
    return 'skill';
  }

  /**
   * @param {string} text 原始文本
   * @param {object} opt { pool:'dark'|'open', defaultCharacter, defaultSource, file }
   * @returns {Array<object>} entries
   */
  function parse(text, opt = {}) {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let section = null; // 'skill' | 'noble'
    let pendingId = null; // {type, code}
    let location = '';
    let defChar = opt.defaultCharacter || '';
    let defSrc = opt.defaultSource || '';
    let cur = null;

    const flush = () => {
      if (!cur) return;
      cur.body = cur.bodyLines.join('\n').replace(/\s+$/g, '').replace(/^\n+/, '');
      // 名字行被拆成两行的情况：【命运的闭环】\n{高稀有度}——小樱（翼·年代记）
      const first = cur.body.split('\n')[0] || '';
      if (!cur.character && /^\s*[{｛]?\s*(高稀有度)?\s*[}｝]?\s*[—]{1,2}/.test(first)) {
        if (HR_RE.test(first)) cur.hr = true;
        const cs = splitCharSource(first.replace(HR_RE, ''));
        cur.character = cs.character; cur.source = cs.source;
        cur.body = cur.body.split('\n').slice(1).join('\n');
      }
      if (!cur.character) { cur.character = defChar; cur.source = cur.source || defSrc; }
      if (!cur.source && cur.character === defChar) cur.source = defSrc;
      delete cur.bodyLines;
      out.push(cur);
      cur = null;
    };

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const line = raw.trim();
      if (!line) { if (cur) cur.bodyLines.push(''); continue; }

      let m;
      if ((m = line.match(LOC_RE))) { flush(); location = m[1]; section = null; continue; }
      if ((m = line.match(SECTION_RE))) {
        flush();
        section = /宝具|礼装/.test(m[1]) ? 'noble' : 'skill';
        continue;
      }
      if ((m = line.match(ID_RE)) && !HEAD_RE.test(line)) {
        flush();
        pendingId = { type: m[1].toUpperCase() === 'B' ? 'noble' : 'skill', code: m[1].toUpperCase() + (m[2] || '') };
        continue;
      }
      if ((m = line.match(HEAD_RE))) {
        flush();
        const name = m[1].trim();
        let rest = line.slice(line.indexOf('】') + 1);
        const hr = HR_RE.test(rest);
        rest = rest.replace(HR_RE, '');
        const cs = splitCharSource(rest);
        cur = {
          name, hr,
          character: cs.character, source: cs.source,
          type: pendingId ? pendingId.type : (section || guessType()),
          code: pendingId ? pendingId.code : '',
          location,
          pool: opt.pool || 'dark',
          file: opt.file || '',
          bodyLines: [],
        };
        pendingId = null;
        continue;
      }
      // 角色标题行：只在还没有条目或刚刚分段时识别
      if (!cur && (m = line.match(CHAR_LINE_RE))) {
        defChar = m[1].trim(); defSrc = m[2].trim();
        continue;
      }
      if (cur) cur.bodyLines.push(raw.replace(/\s+$/, ''));
    }
    flush();
    // 高稀有度标记也可能写在正文首行
    for (const e of out) {
      if (!e.hr && HR_RE.test(e.body.split('\n')[0] || '')) e.hr = true;
      e.kind = detectKind(e.body);
    }
    return out;
  }

  // 卡牌形态（便于显示）：被动 / 卡牌 / 主动 / 充能
  function detectKind(body) {
    const b = body || '';
    const k = [];
    const card = b.match(/\[卡牌(\d+)\]/);
    if (card) k.push('卡牌' + card[1]);
    if (/\[被动/.test(b)) k.push('被动');
    if (/\[充能/.test(b)) k.push('充能');
    const cd = b.match(/\[CD(\d+)\]/);
    if (cd) k.push('CD' + cd[1]);
    if (/\[自由\]/.test(b)) k.push('自由');
    if (/\[反制\]/.test(b)) k.push('反制');
    return k;
  }

  // 卡牌在轮抓中的特殊钩子（按名字识别）
  const DRAFT_HOOKS = {
    '夜天之书': 'yeTian',     // 每个包经过你时可[记录]包内一项技能
    '长臂': 'longArm',        // 抓取时记录本包另一项
    '无主的魔导书': 'grimoire',// 轮抓结束被丢入场内时给夜天之书持有者效果
  };
  function hookOf(e) { return DRAFT_HOOKS[e.name] || null; }

  const api = { parse, splitCharSource, detectKind, hookOf, DRAFT_HOOKS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SGParser = api;
})(typeof self !== 'undefined' ? self : this);
