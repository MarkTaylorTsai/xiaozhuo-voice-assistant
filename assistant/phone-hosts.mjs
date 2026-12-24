// 主機狀態燈：這個版本沒有要看的主機，只留介面。手機問 /phone/hosts 會回 404，App 就不顯示。
export class HostWatch {
  start() {}
  stop() {}
  check() { return Promise.resolve(this.view()); }
  view() { return { at: 0, minutes: 0, owner: null, summary: { total: 0, ok: 0, bad: 0, text: '沒有設定主機檢查' }, checks: [] }; }
  routes() { return async () => null; }
}
