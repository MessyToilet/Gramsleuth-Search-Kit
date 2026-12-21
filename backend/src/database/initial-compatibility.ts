// Frozen SHA-256 digests for the audited 001_initial resources, LF then CRLF.
// Keep these independent of the Qt source tree so packaged services work alone.
const initial = {
  sqlite: {
    backend: ['2599676ce8b0fd9c50cc8ea1cbc488808ba813942464d7e3d298ce59c77f0594',
              '3cdc604b06b3a48e7c72410f7eda254472c0ec03001920160df0048f579f5218'],
    qt: ['bc4183fb0817fd0366c482d660e65c5e6787350b451f426d91b80733501b9a87',
         'd92e6a8ca80b55c81fd4624a050627ba69c3fe81c3f691f46c1d4157c935fa6c'],
  },
  postgresql: {
    backend: ['4f50a153b01117ba815623dcce9d98de8e570d0ace895c1979dfea2f6319d473',
              '00f96838e5cc281605fee5d6e7372a1267f1e1832a1d4dde89493f7bcac25f13'],
    qt: ['3b2312296972537467b17a6d35aa259eefc2d3a86784d1497689e67f2501a853',
         '27c3a5bcf629da67f165272255de97150020b67fad46fa68812529b8fd62ef2f'],
  },
};

export function equivalentInitial(
  provider: keyof typeof initial, version: string, disk: string, recorded: string,
): boolean {
  const { backend, qt } = initial[provider];
  return version === '001_initial' && backend.includes(disk) &&
    (backend.includes(recorded) || qt.includes(recorded));
}
