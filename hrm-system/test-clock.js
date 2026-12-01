// Đồng hồ giả dùng riêng cho test/demo để kết quả không phụ thuộc ngày chạy.
const RealDate = global.Date;

function installTestClock(value = process.env.HRM_TEST_NOW || '2026-11-15T12:00:00+07:00') {
  const fixedTime = RealDate.parse(value);
  if (!Number.isFinite(fixedTime)) throw new Error(`HRM_TEST_NOW không hợp lệ: ${value}`);
  class TestDate extends RealDate {
    constructor(...args) { super(...(args.length === 0 ? [fixedTime] : args)); }
    static now() { return fixedTime; }
  }
  TestDate.parse = RealDate.parse;
  TestDate.UTC = RealDate.UTC;
  global.Date = TestDate;
  return () => { global.Date = RealDate; };
}

module.exports = { installTestClock };
