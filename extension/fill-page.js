// Runs in Chrome's isolated world. Values used for undo stay in this document.
(() => {
  if (globalThis.yezhaiFormBridge) return;
  globalThis.yezhaiFormBridge = true;
  const ids = new WeakMap(),
    journal = [],
    token = crypto.randomUUID();
  let serial = 0;
  const key = (e) => {
    if (!ids.has(e)) ids.set(e, String(++serial));
    return ids.get(e);
  };
  const text = (e) => (e?.innerText || e?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 90);
  const label = (e) =>
    [...(e.labels || [])]
      .map((l) => (l.querySelector('select') ? l.firstChild?.textContent?.trim() : text(l)))
      .filter(Boolean)
      .join(' ') ||
    e.getAttribute('aria-label') ||
    text(e.ownerDocument.getElementById(e.getAttribute('aria-labelledby'))) ||
    e.placeholder ||
    e.name ||
    e.id ||
    '';
  function scan() {
    const list = [],
      groups = new Map();
    function walk(root) {
      for (const e of root.querySelectorAll('*')) {
        if (list.length >= 240) break;
        if (e.shadowRoot) walk(e.shadowRoot);
        if (
          !e.matches('input,textarea,select') ||
          e.matches(
            ':disabled,[readonly],input:is([type=hidden],[type=submit],[type=button],[type=image],[type=file],[type=reset],[type=color],[type=range])',
          ) ||
          e.closest('[hidden],[inert],[aria-hidden=true]') ||
          !e.getClientRects().length
        )
          continue;
        const style = getComputedStyle(e);
        if (
          style.visibility !== 'visible' ||
          style.opacity === '0' ||
          (e.checkVisibility && !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
        )
          continue;
        const type = e.type,
          name = label(e).slice(0, 90),
          hint = [name, e.autocomplete, e.name, e.id, e.placeholder].join(' ').slice(0, 300);
        let skip =
          /验证码|动态码|一次性|安全码|银行卡|信用卡|身份证|支付密码|密钥|令牌|captcha|one.time|\botp\b|verification.?code|security.?code|\bcc-|card.?number|cvv|cvc|ssn|api.?key|token|current-password|旧密码|原密码/i.test(
            hint,
          );
        if (type !== 'password' && /密码|pass.?word|passwd|passcode/i.test(hint)) skip = true;
        if (
          type === 'password' &&
          !/new-password|新密码|确认密码|设置密码|new.?pass|confirm.?pass/i.test(hint)
        )
          skip = true;
        if (/同意|协议|条款|隐私|agree|consent|terms|privacy/i.test(hint) || e.multiple) skip = true;
        const form = e.form ? key(e.form) : '0';
        if (type === 'radio') {
          const id = key(root) + ':' + form + ':' + (e.name || key(e));
          let r = groups.get(id);
          if (!r) {
            r = {
              id: key(e),
              type,
              form,
              name: text(e.closest('fieldset')?.querySelector('legend')) || e.name,
              hint: e.name,
              options: [],
              nodes: [],
              skip,
            };
            groups.set(id, r);
            list.push(r);
          }
          r.options.push(name || e.value);
          r.nodes.push(e);
          r.skip ||= skip;
          continue;
        }
        const options = e.tagName === 'SELECT' ? [...e.options].map((o) => o.text.slice(0, 90)) : [];
        list.push({ id: key(e), name: name || type, hint, type, form, options, nodes: [e], skip });
      }
    }
    walk(document);
    return list;
  }
  function read(r) {
    let e = r.nodes[0];
    if (r.type === 'radio') return r.nodes.findIndex((n) => n.checked);
    return e.type === 'checkbox' ? e.checked : e.value;
  }
  function display(r, v) {
    if (r.type === 'password' || r.skip) return v ? '••••••' : '';
    if (r.type === 'radio') return r.options[v] || '';
    if (r.type === 'checkbox') return v ? '是' : '';
    if (r.options.length) return v ? r.options[r.nodes[0].selectedIndex] || '' : '';
    return String(v).slice(0, 160);
  }
  function set(r, v) {
    let e = r.nodes[0],
      prop = 'value';
    if (r.type === 'radio') {
      e = r.nodes[v] || r.nodes.find((x) => x.checked);
      if (!e) return;
      prop = 'checked';
      v = v >= 0;
    }
    if (r.type === 'checkbox') prop = 'checked';
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), prop).set.call(e, v);
    for (const t of ['input', 'change']) e.dispatchEvent(new Event(t, { bubbles: true, composed: true }));
  }
  const norm = (s) =>
    String(s)
      .toLowerCase()
      .replace(/[\s._-]/g, '');
  function value(r, v) {
    if (r.type === 'checkbox') return /^(是|true|yes|1|on|选中)$/i.test(v);
    if (!r.options.length) return v;
    const opts = [...(r.nodes[0].options || [])],
      n = norm(v);
    const aliases = [
      ['us', 'usa', 'unitedstates', '美国', 'unitedstatesofamerica'],
      ['ca', 'california', '加利福尼亚州'],
      ['wa', 'washington', '华盛顿州'],
      ['ny', 'newyork', '纽约州'],
      ['ma', 'massachusetts', '马萨诸塞州'],
      ['tx', 'texas', '得克萨斯州'],
      ['il', 'illinois', '伊利诺伊州'],
      ['cn', 'china', '中国'],
    ];
    const choices = aliases.find((a) => a.includes(n)) || [n];
    if (n === '标准配送' || n === '加急配送') {
      const pattern = n === '标准配送' ? /standard|标准配送/i : /express|加急配送/i;
      const ix = r.options.findIndex((x) => pattern.test(x));
      if (ix >= 0 && !opts[ix]?.disabled) return opts.length ? opts[ix].value : ix;
    }
    const i = r.options.findIndex(
      (s, i) => choices.includes(norm(s)) || choices.includes(norm(opts[i]?.value ?? r.nodes[i]?.value)),
    );
    if (i < 0 || opts[i]?.disabled) return;
    return opts.length ? opts[i].value : i;
  }
  function handle(msg) {
    if (!['scan', 'undo', 'apply', 'append'].includes(msg.op)) return;
    if (msg.op !== 'scan' && (msg.token !== token || msg.url !== location.href))
      throw Error('页面已变化，请重新识别。');
    const rows = scan();
    if (msg.op === 'scan')
      return {
        token,
        url: location.href,
        fields: rows.map(({ nodes, ...r }, i) => ({
          ...r,
          options: r.skip ? [] : r.options.slice(0, 300),
          value: display(rows[i], read(rows[i])),
        })),
      };
    const changes = [],
      done = [],
      undo = msg.op === 'undo',
      prev = journal.at(-1);
    if ((undo || msg.op === 'append') && (!prev || prev.round !== msg.round))
      throw Error('此轮无法撤销，请重新识别。');
    for (const r of rows) {
      const item = (undo ? prev.changes : msg.items).find((a) => a.id === r.id);
      if (location.href !== msg.url) break;
      if (!item || r.skip || !r.nodes[0].isConnected || r.type !== item.type || r.name !== item.name)
        continue;
      const before = read(r);
      if (undo ? before !== item.after : display(r, before) !== item.before) continue;
      if (!undo && r.type === 'password' && (!item.explicit || before)) continue;
      const oldText = display(r, before);
      const v = undo ? item.old : value(r, item.v);
      if (v === undefined || v === before) continue;
      try {
        set(r, v);
      } catch {
        continue;
      }
      const after = read(r);
      if (after === before) continue;
      changes.push({ id: r.id, type: r.type, name: r.name, old: before, after });
      done.push({ name: r.name, id: r.id, before: oldText, after: display(r, after) });
    }
    if (undo) journal.pop();
    else if (msg.op === 'append') prev.changes.push(...changes);
    else if (done.length) {
      journal.push({ round: msg.round, changes });
      if (journal.length > 12) journal.shift();
    }
    return { done };
  }
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (
      msg?.type !== 'yezhai-fill' ||
      sender.id !== chrome.runtime.id ||
      !sender.url?.startsWith(chrome.runtime.getURL('panel.html'))
    )
      return;
    try {
      reply(handle(msg));
    } catch (e) {
      reply({ error: e.message });
    }
  });
})();
