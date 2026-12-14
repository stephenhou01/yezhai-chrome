// Baidu requires MD5 for each ciphertext part; backup authentication uses AES-GCM.
const constants = Int32Array.from({length:64}, (_, i) => Math.floor(Math.abs(Math.sin(i+1)) * 2**32));
const shifts = [7,12,17,22, 5,9,14,20, 4,11,16,23, 6,10,15,21];

export function md5(bytes) {
  const data = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  data.set(bytes);
  data[bytes.length] = 128;
  const view = new DataView(data.buffer);
  view.setBigUint64(data.length - 8, BigInt(bytes.length) * 8n, true);
  const state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  for (let offset = 0; offset < data.length; offset += 64) {
    let [a,b,c,d] = state;
    for (let i = 0; i < 64; i++) {
      let f, index;
      if (i < 16) { f = (b & c) | (~b & d); index = i; }
      else if (i < 32) { f = (d & b) | (~d & c); index = (5*i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; index = (3*i + 5) % 16; }
      else { f = c ^ (b | ~d); index = (7*i) % 16; }
      const value = a + f + constants[i] + view.getInt32(offset + 4*index, true);
      const shift = shifts[(i >> 4) * 4 + i % 4];
      const next = b + ((value << shift) | (value >>> (32 - shift)));
      a = d; d = c; c = b; b = next | 0;
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d;
  }
  state.forEach((word, i) => view.setInt32(4*i, word, true));
  return Array.from(data.subarray(0,16), byte => byte.toString(16).padStart(2,'0')).join('');
}
