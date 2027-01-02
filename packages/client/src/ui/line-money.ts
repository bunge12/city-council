// What the bus line panel says about money (M6-12): each line's fares, what
// its buses cost and the difference, last month and this month so far, and
// the same for all the city's buses. Every figure is the sim's: a line's own
// from `lineMonth` and `lineLastMonth`, the city's from the two transit
// lines of the ledger, so the total is the budget panel's to the dollar.

import { LINE, type BudgetState } from "@city-council/sim";

/** A month's figures, whole dollars. */
export interface FaresAndCost {
  fares: number;
  cost: number;
  /** The fares less the cost. */
  net: number;
}

/** Last month's figures and this month's so far. */
export interface TwoMonths {
  last: FaresAndCost;
  now: FaresAndCost;
}

const figures = (fares: number, cost: number): FaresAndCost => ({ fares, cost, net: fares - cost });

/** Line `id`'s own money. The arrays are shorter than the lines where the last ones never had any. */
export function lineMoney(budget: Pick<BudgetState, "lineMonth" | "lineLastMonth">, id: number): TwoMonths {
  const of = (a: ArrayLike<number>) => figures(a[2 * id] ?? 0, a[2 * id + 1] ?? 0);
  return { last: of(budget.lineLastMonth), now: of(budget.lineMonth) };
}

/**
 * The whole network's money, off the ledger. More than the lines' own
 * figures add up to: the stops' upkeep, which is no one line's, and what
 * lines deleted since took and cost are in it too.
 */
export function transitMoney(budget: Pick<BudgetState, "month" | "lastMonth">): TwoMonths {
  const of = (a: ArrayLike<number>) => figures(a[LINE.transitFares] ?? 0, a[LINE.transitOperating] ?? 0);
  return { last: of(budget.lastMonth), now: of(budget.month) };
}

/** Whether either month moved any money. */
export function anyMoney({ last, now }: TwoMonths): boolean {
  return [last.fares, last.cost, now.fares, now.cost].some((v) => v !== 0);
}
