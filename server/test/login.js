'use strict';
/* 测试用：入座、加入对局、观战都要登录账号。
 * 按名字自动注册一个账号（同一个名字用同一个账号），请求里没带 session 时自动补上。 */
module.exports = function login(BASE) {
  const accts = new Map();
  let n = 0;
  function sessionFor(name) {
    const key = String(name || '匿名');
    if (!accts.has(key)) {
      let acc = key.replace(/[\s<>"'&\\/]/g, '').slice(0, 12);
      if (acc.length < 2) acc = acc + '号';
      acc = (acc + (++n)).slice(0, 16);
      accts.set(key, fetch(BASE + '/api/account/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: acc, password: 'secret123' }) })
        .then(r => r.json()).then(j => { if (!j.session) throw new Error('注册测试账号失败 ' + JSON.stringify(j)); return j.session; }));
    }
    return accts.get(key);
  }
  const needs = p => /^\/api\/(room\/(join|resume)|game\/join)$/.test(p);
  return {
    sessionFor,
    async body(p, body) {
      if (!needs(p) || !body || body.session !== undefined) return body;
      return Object.assign({}, body, { session: await sessionFor(body.displayName || body.name) });
    },
    async url(p) {
      if (!/[?&]watch=1/.test(p) || /[?&]session=/.test(p)) return p;
      return p + '&session=' + encodeURIComponent(await sessionFor('观战者'));
    },
  };
};
