/// <reference types="vite/client" />
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { bootTwoCompanies, makeAsset } from "../test/kit";
import { api } from "./_generated/api";

describe("self-audit campaigns and employee attestations", () => {
  test("creates campaign, confirms in-app, flags issues via public link with discrepancy, and resolves issues", async () => {
    const { t, admin, tech, viewer, other, userId } = await bootTwoCompanies();
    const techUserId = await userId("ba-tech");
    const viewerUserId = await userId("ba-viewer");

    const assetTech = await makeAsset(admin, "AUD-1");
    const assetViewer = await makeAsset(admin, "AUD-2");
    await admin.mutation(api.custody.assign, { assetId: assetTech, assigneeId: techUserId });
    await admin.mutation(api.custody.assign, { assetId: assetViewer, assigneeId: viewerUserId });

    // Viewer cannot create a campaign.
    await expect(
      viewer.mutation(api.auditCampaigns.create, {
        name: "Unauthorized Audit",
        dueDay: "2027-02-01",
        sendEmails: false,
      }),
    ).rejects.toThrow();

    const { campaignId, totalItems } = await admin.mutation(api.auditCampaigns.create, {
      name: "Q1 Laptop Verification",
      dueDay: "2027-02-15",
      note: "Please confirm you still have your laptop.",
      sendEmails: false,
    });
    expect(totalItems).toBe(2);

    // Other tenant cannot view campaign.
    await expect(other.query(api.auditCampaigns.get, { campaignId })).rejects.toThrow(/not found/i);

    // Tech sees their pending attestation in myPending and confirms it in-app.
    const techPending = await tech.query(api.auditCampaigns.myPending, {});
    expect(techPending.items).toHaveLength(1);
    const techAttestationId = techPending.items[0]!.id;

    await tech.mutation(api.auditCampaigns.submitOwn, {
      attestationId: techAttestationId,
      status: "confirmed",
    });

    // Confirming stamps lastAuditedAt on the asset.
    const updatedAsset = await admin.query(api.assets.get, { assetId: assetTech });
    expect(updatedAsset.lastAuditedAt).toBeTruthy();

    // Viewer cannot submit tech's attestation, and vice versa.
    const viewerPending = await viewer.query(api.auditCampaigns.myPending, {});
    expect(viewerPending.items).toHaveLength(1);
    const viewerAttestationId = viewerPending.items[0]!.id;
    await expect(
      tech.mutation(api.auditCampaigns.submitOwn, {
        attestationId: viewerAttestationId,
        status: "confirmed",
      }),
    ).rejects.toThrow();

    // Set a deterministic test tokenHash for viewer's attestation and report it missing via no-login public link.
    const token = "audit-public-test-token-123456";
    const tokenHash = createHash("sha256").update(token).digest("hex");
    await t.run(async (ctx) => {
      const row = await ctx.db.get(viewerAttestationId);
      expect(row?.tokenHash).toBeTruthy();
      await ctx.db.patch(viewerAttestationId, { tokenHash, tokenExpiresAt: Date.now() + 86_400_000 });
    });

    const publicView = await t.query(api.auditCampaigns.byLink, { token });
    expect(publicView.state).toBe("ok");
    if (publicView.state === "ok") {
      expect(publicView.items).toHaveLength(1);
      expect(publicView.items[0]!.assetTag).toBe("AUD-2");
    }

    await t.mutation(api.auditCampaigns.submitByLink, {
      token,
      attestationId: viewerAttestationId,
      status: "missing",
      note: "Left in Denver office locker",
    });

    // Campaign detail shows 100% completion, 1 confirmed, 1 flagged issue with linked self_audit discrepancy.
    const detail = await admin.query(api.auditCampaigns.get, { campaignId });
    expect(detail.campaign.progress).toMatchObject({
      total: 2,
      confirmed: 1,
      issues: 1,
      resolvedIssues: 0,
      pending: 0,
      completionPct: 100,
    });
    const flagged = detail.items.find((i) => i.id === viewerAttestationId)!;
    expect(flagged.status).toBe("missing");
    expect(flagged.discrepancyId).toBeTruthy();

    // Resolve issue & close campaign.
    await admin.mutation(api.auditCampaigns.resolveIssue, {
      attestationId: viewerAttestationId,
      resolutionNote: "Recovered from Denver locker.",
    });
    await admin.mutation(api.auditCampaigns.setStatus, { campaignId, status: "closed" });

    const finalDetail = await admin.query(api.auditCampaigns.get, { campaignId });
    expect(finalDetail.campaign.status).toBe("closed");
    expect(finalDetail.campaign.progress.resolvedIssues).toBe(1);
  });
});
