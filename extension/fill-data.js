export const patterns = [
  ['邮箱', /e.?mail|邮箱|邮件|接收通知的账号/i],
  ['手机号', /电话|手机|联系电话|phone|mobile|\btel\b/i],
  ['邮编', /邮编|邮政编码|zip|postal/i],
  ['公寓号', /apartment|apt\b|unit\b|address.?line.?2|address.?2|公寓号|门牌号/i],
  ['国家', /国家|country/i],
  ['州', /省|州|state|province|address-level1/i],
  ['城市', /城市|市区|city|town|address-level2/i],
  ['街道地址', /街道|详细地址|地址|寄送地点|street|address/i],
  ['公司名称', /企业|公司|单位|组织|company|organi[sz]ation/i],
  ['昵称', /昵称|用户名|user.?name|nickname/i],
  ['姓', /姓氏|^姓$|last.?name|family.?name/i],
  ['名', /^名$|first.?name|given.?name/i],
  ['姓名', /姓名|名字|联系人|收件人|收货人|name|contact/i],
  ['配送方式', /配送|delivery|shipping/i],
  ['生日', /生日|birth|bday/i],
  ['性别', /性别|gender|sex\b/i],
];
export const defaults = [
  '姓名',
  '手机号',
  '邮箱',
  '国家',
  '州',
  '城市',
  '街道地址',
  '公寓号',
  '邮编',
  '公司名称',
  '昵称',
];
export function identify(f) {
  if (f.type === 'password') return '新密码';
  if (f.type === 'email') return '邮箱';
  if (f.type === 'tel') return '手机号';
  for (const s of [f.name, f.hint || '']) {
    const item = patterns.find(([, re]) => re.test(s.trim()));
    if (item) return item[0];
  }
  return f.name;
}
const locations = [
  ['California', 'San Francisco', '94107', 'Example Ave'],
  ['Washington', 'Seattle', '98101', 'Sample St'],
  ['New York', 'New York', '10001', 'Demo Lane'],
  ['Massachusetts', 'Boston', '02108', 'Example St'],
  ['Texas', 'Austin', '78701', 'Example Blvd'],
  ['Illinois', 'Chicago', '60601', 'Sample Drive'],
];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
export function address(index) {
  const [state, city, zip, street] = locations[index] || pick(locations);
  return {
    国家: 'United States',
    州: state,
    城市: city,
    街道地址: 1 + Math.floor(Math.random() * 990) + ' ' + street,
    邮编: zip,
  };
}
export function password() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
  return (
    'aZ7!' + Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => chars[x % chars.length]).join('')
  );
}
export function generate() {
  const first = pick(['Mia', 'Noah', 'Lin', 'Leo', 'Avery', 'Alex', 'Lily']),
    last = pick(['Chen', 'Lin', 'Wang', 'Lee', 'Smith', 'Wilson']);
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 10000;
  return {
    ...address(),
    公寓号: 1 + (n % 70) + 'B',
    姓名: first + ' ' + last,
    姓: last,
    名: first,
    手机号: '+120255501' + String(n % 100).padStart(2, '0'),
    邮箱: first.toLowerCase() + n + '@example.com',
    公司名称: 'Example Studio ' + n,
    昵称: 'Leaf' + n,
    生日: '199' + (n % 10) + '-05-12',
    性别: pick(['男', '女']),
    配送方式: '标准配送',
  };
}
export function randomFor(f, values = generate()) {
  const k = identify(f);
  if (f.type === 'password') return values['新密码'] || password();
  if (f.type === 'checkbox') return '是';
  if (f.options?.length) {
    const opts = f.options.filter((x) => x && !/^(请选择|选择|select|choose|--)/i.test(x));
    const abbreviations = {
      'United States': 'US',
      California: 'CA',
      Washington: 'WA',
      'New York': 'NY',
      Massachusetts: 'MA',
      Illinois: 'IL',
      Texas: 'TX',
    };
    const exact = opts.find(
      (x) => x.toLowerCase() === String(values[k]).toLowerCase() || x === abbreviations[values[k]],
    );
    if (exact) return exact;
    if (k === '州' || k === '国家') return values[k];
    return pick(opts) || '';
  }
  if (f.type === 'date') return values['生日'];
  if (f.type === 'number') return String(1 + Math.floor(Math.random() * 90));
  if (f.type === 'url') return 'https://example.com';
  return Object.hasOwn(values, k) ? values[k] : '示例' + Math.floor(Math.random() * 10000);
}
export function localText(t) {
  const result = Object.create(null);
  const city = [
    /旧金山|San Francisco/i,
    /西雅图|Seattle/i,
    /纽约|New York/i,
    /波士顿|Boston/i,
    /奥斯汀|Austin/i,
    /芝加哥|Chicago/i,
  ].findIndex((re) => re.test(t));
  if (city >= 0 || /美国|USA|United States|随机地址|换个地址/i.test(t)) Object.assign(result, address(city));
  const pasted = t.match(/(\d+\s[^,，\n]+)[,，]\s*([a-z ]+)[,，]\s*([a-z ]+?)\s+(\d{5}(?:-\d{4})?)/i);
  if (pasted)
    Object.assign(result, {
      国家: 'United States',
      街道地址: pasted[1],
      城市: pasted[2],
      州: city >= 0 ? result['州'] : pasted[3],
      邮编: pasted[4],
    });
  const unit = t.match(/(?:公寓号?|Apt)\s*(?:改为|改成|是)?\s*([0-9]+[a-z]?)/i);
  if (unit) result['公寓号'] = unit[1];
  else if (/带公寓/.test(t)) result['公寓号'] = generate()['公寓号'];
  if (/加急|标准配送/.test(t)) result['配送方式'] = /加急/.test(t) ? '加急配送' : '标准配送';
  if (/生成.*(联系人|公司)|随机(姓名|名字|电话|邮箱)|换个邮箱/.test(t)) {
    const data = generate();
    for (const k of ['姓名', '公司名称', '邮箱', '手机号'])
      if (
        t.includes(k.slice(0, 2)) ||
        /联系人/.test(t) ||
        (k === '姓名' && /名字/.test(t)) ||
        (k === '手机号' && /电话/.test(t))
      )
        result[k] = data[k];
  }
  for (const part of t.split(/[，,；;\n。]/)) {
    const m = part.trim().match(/^(.{1,24}?)(?:改为|改成|换成|设为|[:：])\s*(.{1,250})$/);
    if (m && !/密码|验证码|密钥|password|token/i.test(m[1])) {
      const key = identify({ name: m[1] });
      if (key !== '街道地址' || city < 0) result[key] = m[2].trim();
    }
  }
  const email = t.match(/[\w.+-]+@[\w.-]+\.[a-z]+/i);
  if (email) result['邮箱'] = email[0];
  return result;
}
export function match(f, profiles) {
  const key = identify(f),
    matches = [];
  for (const p of profiles) {
    const field =
      p.fields.find((x) => x.name === f.name && x.value) ||
      p.fields.find((x) => x.name === key && x.value) ||
      p.fields.find((x) => identify({ name: x.name }) === key && x.value);
    if (field) matches.push({ profile: p.name, field: field.name, v: field.value });
  }
  return matches;
}
