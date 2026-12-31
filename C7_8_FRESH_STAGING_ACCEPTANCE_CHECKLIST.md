# Fresh C7 staging acceptance checklist

Status: **pending**. Nothing here is live-verified or owner-accepted.

Local evidence: 72 deployment-toolchain tests, 131 Functions tests, 49 Rules tests and the demo-only fresh lifecycle passed. The lifecycle includes callable checkout, metrics, shipment, cancellation/restock, review approval, return suspension and global review reconciliation. Web checks passed with 371 tests and four skips; existing Android staging/demo tasks passed. These results do not check any box that requires live staging.

- [ ] Owner approves exact globally available project ID, billing, Firestore/Storage locations, app IDs, identities, budget and protected environment.
- [ ] Project created fresh with independent creation LRO, matching Admin Activity and no-import evidence; actual organization or personal parent verified; effective IAM scoped to the actual hierarchy; unexpected writers and broad IAM absent. Stop if personal project creation audit is unavailable.
- [ ] Firebase Storage default bucket created or linked through the Firebase API, then read back as a registered default bucket; underlying GCS name and location match.
- [ ] Genuine Android and Web Firebase configuration installed privately; wrong-project tests pass; App Check uses approved live providers.
- [ ] Exact source guard passes: 88 exports, 86 callables, one trigger, one schedule, 48 indexes, five overrides, one TTL.
- [ ] Checkout admission closes before any customer mutation endpoint is deployed.
- [ ] Functions, Rules, indexes, Storage Rules, TTL, runtime/secret and Scheduler configuration match independent deployed evidence.
- [ ] Durable release ledger reaches `ARTIFACTS_VERIFIED` from independently collected proof.
- [ ] Empty metric generation and review state reconcile and certify with no imported business records.
- [ ] Deterministic synthetic product/customer fixture uses trusted paths; no fake historical order or review is seeded.
- [x] Demo emulator synthetic PNG uploaded through begin/finalize media callables, processed into approved full/thumbnail objects, associated with a product and banner through admin callables.
- [ ] Staging fixture runs only after protected C7.8B provisioning and approved opening, with dedicated synthetic identities and bounded exact operations; no direct historical order/review seeding. Verify its live rerun without deleting business records.
- [x] Demo complete lifecycle reruns against the same emulator state without duplicate orders, metric contributions, inventory changes or reviews; exact checkout request IDs preserved. The two-pass Auth/Firestore/Functions/Storage emulator command exited 0.
- [ ] Android and Web Admin run against fresh C7 only; permissions, project-bound journals and caches are verified.
- [ ] First C7 checkout, replay, order lifecycle, cancellation, return, metric receipt, customer review, moderation, public projection and rating aggregation pass through actual application paths.
- [ ] Dashboard displays verified coverage honestly and collected revenue remains unavailable without settlement evidence.
- [ ] Owner separately approves opening checkout after readiness, rollback and cost review.

Manual browser and installed Android acceptance, live artifact attestation, hosted Node 22 CI, provisioning and deployment remain future gates. The existing C6 staging and production projects must remain unchanged.
