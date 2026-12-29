import { describe, expect, it } from "vitest";
import { incomeByYear, incomeSummary, labelledMessage, looksLikeRefund, payerCanFile, payersOf, type IncomeRow } from "@/lib/income";

/** Income added up by stream, month and year: made-up payers and amounts. */
const today = "2026-12-29";
const streams = [
  { id: "s_job", name: "Job" },
  { id: "s_videos", name: "Videos" },
  { id: "s_empty", name: "Tutoring" },
];
const row = (id: string, date: string, amount: number, name: string, streamId: string | null = null): IncomeRow => ({ id, date, amount, name, streamId });
const rows: IncomeRow[] = [
  row("p1", "2026-12-23", 100_000, "ACME PAYROLL", "s_job"),
  row("p2", "2026-12-09", 60_000, "ACME PAYROLL", "s_job"),
  row("p3", "2026-11-25", 100_000, "ACME PAYROLL", "s_job"),
  row("p4", "2025-12-24", 90_000, "ACME PAYROLL", "s_job"),
  row("v1", "2026-12-28", 12_000, "VIDCO", "s_videos"),
  row("v2", "2026-03-02", 8_000, "VIDCO", "s_videos"),
  row("i1", "2026-12-31", 300, "Interest earned"),
  row("i2", "2026-11-30", 250, "Interest earned"),
  row("t1", "2026-12-04", 50_000, "STATE TAX 310"),
  // Labelled for a stream that has since been removed: counted with the unlabelled.
  row("g1", "2026-10-10", 4_000, "OLD GIG", "s_gone"),
];

describe("income by stream", () => {
  const s = incomeSummary(rows, streams, today);

  it("covers the last twelve months, oldest first", () => {
    expect(s.months).toHaveLength(12);
    expect(s.months[0]).toBe("2026-01");
    expect(s.months[11]).toBe("2026-12");
  });

  it("adds each stream up for this month, this year and last year", () => {
    const job = s.streams.find((x) => x.id === "s_job")!;
    expect(job).toMatchObject({ name: "Job", month: 160_000, year: 260_000, lastYear: 90_000, all: 350_000, count: 4, last: "2026-12-23" });
    expect(job.months[11]).toBe(160_000);
    expect(job.months[10]).toBe(100_000);
    expect(job.months[0]).toBe(0);
    const videos = s.streams.find((x) => x.id === "s_videos")!;
    expect(videos).toMatchObject({ month: 12_000, year: 20_000, lastYear: 0, count: 2, last: "2026-12-28" });
    expect(videos.months[2]).toBe(8_000);
  });

  it("lists the biggest stream of the year first, and keeps one with nothing in it yet", () => {
    expect(s.streams.map((x) => x.id)).toEqual(["s_job", "s_videos", "s_empty"]);
    expect(s.streams[2]).toMatchObject({ month: 0, year: 0, all: 0, count: 0, last: null });
  });

  it("keeps money with no label, or a label that's gone, apart", () => {
    // A deposit dated after today (the bank posts interest ahead) still belongs to its month.
    expect(s.unlabelled).toMatchObject({ month: 50_300, year: 54_550, count: 4 });
  });

  it("totals everything, so streams and the unlabelled add up to it", () => {
    expect(s.total.year).toBe(260_000 + 20_000 + 54_550);
    expect(s.total.month).toBe(s.unlabelled.month + s.streams.reduce((sum, x) => sum + x.month, 0));
    expect(s.total.months.reduce((a, b) => a + b, 0)).toBe(s.total.year);
    expect(s.total.lastYear).toBe(90_000);
  });

  it("never counts money out", () => {
    const withOut = incomeSummary([...rows, row("x", "2026-12-20", -5_000, "ACME PAYROLL", "s_job")], streams, today);
    expect(withOut.streams[0].month).toBe(160_000);
  });
});

describe("year by year", () => {
  it("lists each year's total, newest first", () => {
    expect(incomeByYear(rows.filter((r) => r.streamId === "s_job"))).toEqual([
      { year: "2026", total: 260_000, count: 3 },
      { year: "2025", total: 90_000, count: 1 },
    ]);
  });
});

describe("who paid", () => {
  it("groups deposits by the bank's name for the payer, newest first, with a deposit to label from", () => {
    const payers = payersOf(
      rows.filter((r) => r.streamId === null),
      (name) => name.toLowerCase(),
    );
    expect(payers).toEqual([
      { key: "interest earned", name: "interest earned", count: 2, total: 550, last: "2026-12-31", txId: "i1" },
      { key: "state tax", name: "state tax 310", count: 1, total: 50_000, last: "2026-12-04", txId: "t1" },
    ]);
  });

  it("keeps apart payers whose names are only numbers", () => {
    const payers = payersOf([row("a", "2026-12-01", 100, "1234"), row("b", "2026-12-02", 200, "5678")], (n) => n);
    expect(payers).toHaveLength(2);
    expect(payers.every((p) => p.key === "")).toBe(true);
  });
});

describe("telling a refund from money in", () => {
  const spent = [
    { name: "PARTS BARN 4411", amount: -31_200, date: "2026-12-01" },
    { name: "VIDCO", amount: -1_399, date: "2026-12-10" },
    { name: "OLD SHOP", amount: -9_000, date: "2026-07-01" },
  ];
  const base = { date: "2026-12-20", onCard: false, bankText: "" };

  it("is a refund when it comes back on a card", () => {
    expect(looksLikeRefund({ ...base, name: "ANYWHERE", amount: 2_000, onCard: true }, spent)).toBe(true);
  });

  it("is a refund when the bank says so", () => {
    expect(looksLikeRefund({ ...base, name: "Parts Barn", amount: 2_000, bankText: "PARTS BARN 4411 MAIN ST (RETURN)" }, [])).toBe(true);
    expect(looksLikeRefund({ ...base, name: "Shop", amount: 2_000, bankText: "REFUND SHOP ONLINE" }, [])).toBe(true);
  });

  it("is a refund when at least that much was spent there in the last ninety days", () => {
    expect(looksLikeRefund({ ...base, name: "PARTS BARN 4411", amount: 3_745 }, spent)).toBe(true);
  });

  it("is not a refund when it's more than was ever spent there: being paid by a company you also pay", () => {
    expect(looksLikeRefund({ ...base, name: "VIDCO", amount: 10_058 }, spent)).toBe(false);
  });

  it("is not a refund when the spending there was long ago, or nothing was spent there", () => {
    expect(looksLikeRefund({ ...base, name: "OLD SHOP", amount: 2_000 }, spent)).toBe(false);
    expect(looksLikeRefund({ ...base, name: "STATE TAX 310", amount: 50_000 }, spent)).toBe(false);
  });
});

describe("what the message says after labelling", () => {
  it("names the stream, and the payer when every deposit from them was labelled", () => {
    expect(labelledMessage({ name: "Videos" }, "Vidco", false, 1)).toBe("Counted as Videos.");
    expect(labelledMessage({ name: "Videos" }, "Vidco", true, 1)).toBe("Every deposit from Vidco counts as Videos now.");
    expect(labelledMessage({ name: "Videos" }, "Vidco", true, 4)).toBe("Every deposit from Vidco counts as Videos now (4 so far).");
    expect(labelledMessage(null, "Vidco", false, 1)).toBe("Income stream removed.");
    expect(labelledMessage(null, "Vidco", true, 3)).toBe("Stopped adding Vidco. Those deposits still count as income.");
  });
});

describe("which deposits a remembered payer can file", () => {
  const base = { amount: 10_058, accountType: "depository", category: "other", name: "Vidco", bankText: "VIDCO PAYOUT 8841" };

  it("takes money into a bank account from the payer, whatever the bank filed it under", () => {
    expect(payerCanFile(base)).toBe(true);
    expect(payerCanFile({ ...base, category: "income" })).toBe(true);
    // A payout the bank calls a transfer is still a payout: only the person's own money moving is left out.
    expect(payerCanFile({ ...base, category: "transfer" })).toBe(true);
    expect(payerCanFile({ ...base, amount: 42 })).toBe(true);
  });

  it("leaves the person's own money alone: a round-up, or money to or from one of their vaults", () => {
    expect(payerCanFile({ ...base, amount: 42, category: "transfer" })).toBe(false);
    expect(payerCanFile({ ...base, category: "transfer", bankText: "Roundup *VIDCO" })).toBe(false);
    expect(payerCanFile({ ...base, name: "From Trip Vault", bankText: "From Trip Vault" })).toBe(false);
  });

  it("leaves money back alone: on a card, or what the bank calls a refund", () => {
    expect(payerCanFile({ ...base, accountType: "credit" })).toBe(false);
    expect(payerCanFile({ ...base, accountType: "loan" })).toBe(false);
    expect(payerCanFile({ ...base, bankText: "VIDCO REFUND 8841" })).toBe(false);
    expect(payerCanFile({ ...base, amount: -1_399 })).toBe(false);
    expect(payerCanFile({ ...base, amount: 0 })).toBe(false);
  });
});
