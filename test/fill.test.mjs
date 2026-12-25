import test from 'node:test';
import assert from 'node:assert/strict';
import { identify, localText, match, generate, randomFor, password } from '../extension/fill-data.js';
test('A request can change address fields without regenerating identity', () => {
  const result = localText('地址改到西雅图，加上公寓号 5B，姓名和邮箱不变。');
  assert.equal(result['州'], 'Washington');
  assert.equal(result['城市'], 'Seattle');
  assert.equal(result['公寓号'], '5B');
  assert.equal(result['姓名'], undefined);
  assert.equal(result['邮箱'], undefined);
  assert.equal(localText('42 Example St, Boston, MA 02108, USA')['邮编'], '02108');
  assert.equal(localText('姓名：林小新，邮箱：lin@example.com，密码：not-for-storage')['密码'], undefined);
});
test('Field matching preserves profile order and alternate candidates', () => {
  assert.equal(identify({ name: 'Address line 2' }), '公寓号');
  const sources = ['个人', '工作'].map((name, i) => ({
    name,
    fields: [{ name: '邮箱', value: i + '@example.com' }],
  }));
  assert.deepEqual(
    match({ name: '接收通知的账号' }, sources).map((x) => x.v),
    ['0@example.com', '1@example.com'],
  );
  assert.equal(match({ name: '收件人' }, sources).length, 0);
});
test('Local generation respects option labels and confines test emails to example.com', () => {
  const data = generate();
  assert.match(data['邮箱'], /@example\.com$/);
  assert.equal(randomFor({ name: 'State', options: ['CA', 'WA'] }, { 州: 'Washington' }), 'WA');
  assert.notEqual(password(), password());
});
