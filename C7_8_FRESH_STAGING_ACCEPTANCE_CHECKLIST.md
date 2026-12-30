# Fresh C7 staging acceptance checklist

Status: **pending**. Nothing here is live-verified or owner-accepted.

- [ ] Owner approves exact globally available project ID, billing, Firestore/Storage locations, app IDs, identities, budget and protected environment.
- [ ] Project created fresh with independent creation and no-import evidence; unexpected writers and broad IAM absent.
- [ ] Genuine Android and Web Firebase configuration installed privately; wrong-project tests pass; App Check uses approved live providers.
- [ ] Exact source guard passes: 88 exports, 86 callables, one trigger, one schedule, 48 indexes, five overrides, one TTL.
- [ ] Checkout admission closes before any customer mutation endpoint is deployed.
- [ ] Functions, Rules, indexes, Storage Rules, TTL, runtime/secret and Scheduler configuration match independent deployed evidence.
- [ ] Durable release ledger reaches `ARTIFACTS_VERIFIED` from independently collected proof.
- [ ] Empty metric generation and review state reconcile and certify with no imported business records.
- [ ] Deterministic synthetic product/customer fixture uses trusted paths; no fake historical order or review is seeded.
- [ ] Android and Web Admin run against fresh C7 only; permissions, project-bound journals and caches are verified.
- [ ] First C7 checkout, replay, order lifecycle, cancellation, return, metric receipt, customer review, moderation, public projection and rating aggregation pass through actual application paths.
- [ ] Dashboard displays verified coverage honestly and collected revenue remains unavailable without settlement evidence.
- [ ] Owner separately approves opening checkout after readiness, rollback and cost review.

Manual browser and installed Android acceptance, live artifact attestation, hosted Node 22 CI, provisioning and deployment remain future gates. The existing C6 staging and production projects must remain unchanged.
