// Final audit fixes (2026-12-05, pre-handover): lifecycle actions
// that move customerStatus must never run while a restriction stands
// (they orphaned the restriction record and made it unliftable);
// linking a record to a support case validates existence and
// ownership exactly like case creation does; card designs are
// runtime-validated like every other enum input; and the billing
// time windows run on the dataset's own clock, not the wall clock.
import { describe, expect, it } from "vitest";
import { localOperations, syncDirectory } from "@/services/actions";
import { getState } from "@/services/store";
import { EMPLOYEES } from "@/data/demo/seed";

const asAdmin = () => syncDirectory("emp_01", EMPLOYEES);
const cust = (id: string) => getState().customers.find((c) => c.id === id)!;

describe("audit fixes 2026-12-05", () => {
  it("KYC and issuance actions pause while a restriction stands, and the lift still restores", async () => {
    asAdmin();
    const pending = getState().customers.find(
      (c) => c.kycStatus === "Pending" && c.customerStatus !== "Closed" && !c.restriction,
    )!;
    const before = pending.customerStatus;
    await localOperations.restrictCustomer(
      pending.id,
      "Operational Freeze",
      "Suspect Fraud",
      "Fraud concern raised during onboarding review.",
    );
    expect(cust(pending.id).customerStatus).toBe("Restricted");

    await expect(
      localOperations.escalateKyc(pending.id, "Needs a manual look at these documents."),
    ).rejects.toThrow(/restricted/);
    await expect(
      localOperations.recordKycDecision(pending.id, "Approved", "Documents verified."),
    ).rejects.toThrow(/restricted/);
    await expect(localOperations.requestAccountIssuance(pending.id)).rejects.toThrow(/restricted/);
    // Nothing moved: the record and the status still agree.
    expect(cust(pending.id).customerStatus).toBe("Restricted");
    expect(cust(pending.id).restriction).not.toBeNull();

    await localOperations.liftRestriction(pending.id, "Concern cleared by Compliance review.");
    expect(cust(pending.id).customerStatus).toBe(before);
    expect(cust(pending.id).restriction).toBeNull();

    // And the case can move again once the restriction is gone.
    await localOperations.escalateKyc(pending.id, "Needs a manual look at these documents.");
    expect(cust(pending.id).kycStatus).toBe("Under Review");
  });

  it("linkCaseRecord enforces the same existence and ownership checks as case creation", async () => {
    asAdmin();
    const a = getState().customers.find((c) => c.customerStatus === "Active")!;
    const aTxn = getState().transactions.find((t) => t.customerId === a.id)!;
    const bTxn = getState().transactions.find((t) => t.customerId !== a.id)!;
    const { id } = await localOperations.createSupportCase({
      customerId: a.id,
      subject: "Customer reports a missing transfer",
      message: "Investigating a transfer the customer says never arrived.",
      category: "General Inquiry",
      priority: "Normal",
    });
    await expect(
      localOperations.linkCaseRecord(id, { type: "transaction", id: bTxn.id }),
    ).rejects.toThrow(/must belong to this customer/);
    await expect(
      localOperations.linkCaseRecord(id, { type: "account", id: "acc_does_not_exist" }),
    ).rejects.toThrow(/must belong to this customer/);
    await expect(
      localOperations.linkCaseRecord(id, { type: "gadget", id: "x" } as never),
    ).rejects.toThrow(/Invalid link type/);
    await localOperations.linkCaseRecord(id, { type: "transaction", id: aTxn.id });
    const sc = getState().supportCases.find((x) => x.id === id)!;
    expect(sc.links).toEqual([{ type: "transaction", id: aTxn.id }]);
  });

  it("card designs are validated against the design list", async () => {
    asAdmin();
    const card = getState().cards.find(
      (c) => c.cardType === "Physical" && c.cardStatus === "Active",
    )!;
    await expect(
      localOperations.createReplacement({
        cardId: card.id,
        design: "Neon Nights" as never,
        reason: "Damaged card",
        notes: "",
      }),
    ).rejects.toThrow(/card design/);
  });

  it("a support case can be assigned to Banking Operations (support.manage granted 2026-12-05)", async () => {
    asAdmin();
    const a = getState().customers.find((c) => c.customerStatus === "Active")!;
    const { id } = await localOperations.createSupportCase({
      customerId: a.id,
      subject: "Transfer stuck in pending",
      message: "Customer's Interac transfer has been pending for two days.",
      category: "General Inquiry",
      priority: "Normal",
    });
    // emp_05 is Banking Operations: before the grant this assignment
    // was rejected, because assignees must hold support.manage.
    await localOperations.updateCase(id, { assignedEmployeeId: "emp_05" });
    expect(getState().supportCases.find((x) => x.id === id)!.assignedEmployeeId).toBe("emp_05");
  });

  it("the Plus retry window runs on the dataset's clock, not the wall clock", async () => {
    asAdmin();
    // Olivia Thompson's renewal failed 12 days before the demo
    // dataset's present and her new billing date is 18 days after it:
    // in data time the retry window is open, whatever the calendar
    // says. On the wall clock the window read as closed, so attempts
    // were rejected and the downgrade looked due.
    const olivia = getState().customers.find(
      (c) => c.firstName === "Olivia" && c.lastName === "Thompson",
    )!;
    const sub = getState().subscriptions.find((s) => s.customerId === olivia.id)!;
    expect(sub.billingOutstandingSince).toBeTruthy();
    // Downgrade first, while the subscription's own timestamps are
    // still the seeded ones the window anchors to: it must refuse,
    // because in data time the retries are still open.
    await expect(localOperations.downgradeForNonPayment(olivia.id)).rejects.toThrow(
      /Retries are still open/,
    );
    await localOperations.recordRenewalAttempt(olivia.id, false);
    expect(cust(olivia.id).customerStatus).not.toBe("Closed");
    expect(getState().subscriptions.find((s) => s.customerId === olivia.id)!.plan).toBe("Plus");
  });
});
