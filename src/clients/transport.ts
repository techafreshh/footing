// Narrow transport abstraction shared by the watcher, the seed script, and
// the catalogue adapter. Callers only see these five reads; the live and
// offline implementations behind them are interchangeable.
export interface Transport {
  listCompanies(): Promise<unknown>;
  listGovernments(): Promise<unknown>;
  listEntities(): Promise<unknown>;
  historyPage(
    entityId: string,
    page: number,
    perPage: number,
    coinId?: string,
  ): Promise<unknown>;
  coinHistory(coinId: string, ddMmYyyy: string): Promise<unknown>;
}
