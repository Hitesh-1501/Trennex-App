# C5.6.3B Firestore index compatibility review

**10 December 2026. Staging only.** This review compares the 38 definitions in the failed deployment revision with the catalog, dashboard, media and inventory queries and the read-only staging index inventory. It supersedes earlier prospective counts of 38. No live index was deleted or modified by this review.

Firestore appends `__name__` to ordered indexes. A declaration containing one ordinary field plus `__name__` is a single-field index, not a necessary composite; the Cloud API rejected the `mediaUploadTickets` declaration. The identical `inventory` declaration would have failed later. Default ascending single-field indexing remains enabled for `expiresAt` and `productId`; neither has a disabling field override. Therefore the cleanup query and unfiltered-by-stock inventory pagination retain their index support without either composite. See [Firestore index properties](https://docs.cloud.google.com/firestore/docs/reference/rest/Shared.Types) and [index overview](https://firebase.google.cn/docs/firestore/query-data/index-overview?hl=en).

## Complete 38-definition review

The numbers below refer to the **failed 38-entry revision**. `Retain` means structurally valid and kept in the reviewed 36-entry manifest. C4 entries 1–26 were already READY in staging and are retained to avoid unapproved index deletion, including compatibility for existing Android and checkout query paths; retention does not assert that every historical C4 query shape is still exercised today. C5 queries were checked against `functions/admin/media/media-repository.js` and `functions/admin/inventory/inventory-repository.js`.

| Old # | Collection and indexed fields | Decision / query role |
| --- | --- | --- |
| 1 | products: status, updatedAt | Retain; catalog status listing. |
| 2 | products: categoryId, status, updatedAt | Retain; category-filtered listing. |
| 3 | products: brandId, status, updatedAt | Retain; brand-filtered listing. |
| 4 | products: status, normalizedName | Retain; search/status. |
| 5 | variants: active, sortOrder | Retain; variant listing. |
| 6 | items (collection group): active, productId | Retain; active cart-item dependency check. |
| 7 | categories: active, sortOrder | Retain; category listing. |
| 8 | categories: parentId, sortOrder | Retain; child listing. |
| 9 | categories: parentId, active, sortOrder | Retain; filtered child listing. |
| 10 | categories: path CONTAINS, active | Retain; descendant dependency check. |
| 11 | brands: active, sortOrder | Retain; brand listing. |
| 12 | products: status, brandId | Retain; brand dependency check. |
| 13 | banners: active, actionType, actionValue | Retain; catalog dependency check. |
| 14 | products: status, featured, sortOrder | Retain; featured catalog. |
| 15 | products: status, newArrival, publishedAt | Retain; new arrivals. |
| 16 | products: status, categoryId, sortOrder | Retain; category catalog. |
| 17 | products: status, categoryId, minPriceMinor ASC | Retain; ascending price. |
| 18 | products: status, categoryId, minPriceMinor DESC | Retain; descending price. |
| 19 | products: status, categoryId, ratingAverage DESC | Retain; rating sort. |
| 20 | banners: placement, active, sortOrder | Retain; banner listing. |
| 21 | orders: userId, placedAt DESC | Retain; customer order history. |
| 22 | orders: userId, status, placedAt DESC | Retain; filtered order history. |
| 23 | orders: schemaVersion, status, currency, placedAt DESC | Retain; dashboard order aggregation/list. |
| 24 | orders: schemaVersion, status, currency, placedAt ASC | Retain; order reporting compatibility. |
| 25 | orders: schemaVersion, status, currency, totalMinor | Retain; dashboard revenue query. |
| 26 | notifications (collection group): readAt, createdAt DESC | Retain; notification list. |
| 27 | mediaUploadTickets: uid, state, createdAt DESC | Retain; pending ticket list; already CREATING in partial staging deployment. |
| 28 | mediaUploadTickets: expiresAt, __name__ ASC | **Remove**; expiry cleanup uses the default single-field index. Cloud rejected this declaration. |
| 29 | mediaAssets: status, createdAt DESC | Retain; media list status/date. |
| 30 | mediaAssets: contentType, createdAt DESC | Retain; media list type/date. |
| 31 | mediaAssets: status, contentType, createdAt DESC | Retain; media list combined filters/date. |
| 32 | mediaAssets: status, normalizedName | Retain; status/name prefix. |
| 33 | mediaAssets: contentType, normalizedName | Retain; type/name prefix. |
| 34 | mediaAssets: status, contentType, normalizedName | Retain; combined filters/name prefix. |
| 35 | mediaAssets: sha256, status | Retain; approved duplicate check. |
| 36 | inventory: productId, __name__ ASC | **Remove**; product-filtered document-ID pagination uses default single-field index. |
| 37 | inventory: productId, available, __name__ ASC | Retain; product and stock-state filter, ordered by available. |
| 38 | stockMovements: variantId, createdAt DESC, __name__ DESC | Retain; variant movement history. |

The final reviewed plan is **36 composites: 26 C4 + 8 media + 2 inventory**, with the original four field overrides unchanged. Every retained composite has at least two non-`__name__` fields. The validator now rejects single-field-only declarations, duplicate entries and invalid document-name placement before cloud deployment; it compares exact exports, definitions, overrides and reviewed source hashes.

## Partial deployment and resume boundary

Read-only inspection found **23 ACTIVE** `asia-south1` Functions, including `refreshInventoryAvailability` revision `refreshinventoryavailability-00001-duw` with retry enabled. Its Eventarc trigger exists in `nam5`; delivery health has **not** been exercised. Firestore had **27** composites: the 26 C4 indexes READY and the first media ticket index CREATING. A READY state for the latter and the nine still missing indexes must be confirmed after deployment. Firestore Rules release `c80a2b81-1548-4d88-a7ef-ff94f268ff5a` and Storage Rules release `bd22a4fe-d4f8-4c77-b25d-819df46fae4f` were unchanged. `catalogMigration/c4` remained READY; C5 media and inventory markers were absent.

The authenticated pre-deploy index guard compares actual staging indexes and field overrides with the reviewed manifest. It requires every original C4 index, allows only an exact subset of the ten C5 indexes, rejects any unknown/duplicate index or override drift, and therefore prevents the Firebase CLI from silently deleting an unreviewed index during this resume. The post-deploy guard requires the exact 36 definitions and four overrides. The existing function guard accepts the already deployed retry-enabled trigger, skips scoped `--force`, and requires all 36 reviewed Functions after deployment. The main deploy still runs without `--force`. All manifest, strict audit, protected-environment, WIF and staging-target gates remain in place. A fresh, separate owner approval and successful hosted CI are required before another deployment attempt.
