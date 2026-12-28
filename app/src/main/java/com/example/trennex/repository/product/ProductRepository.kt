package com.example.trennex.repository.product

import com.example.trennex.BuildConfig
import com.example.trennex.data.model.CategoryApiResponse
import com.example.trennex.data.model.ProductResponse
import com.example.trennex.data.model.ReviewResponse
import com.example.trennex.data.model.catalog.CatalogCategory
import com.example.trennex.data.model.catalog.CatalogDocumentMapper
import com.example.trennex.data.model.catalog.CatalogProduct
import com.example.trennex.data.model.catalog.CatalogVariant
import com.example.trennex.data.model.catalog.HomeCatalogContent
import com.example.trennex.data.remote.network.RetrofitInstance
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

class ProductRepository(
    private val firestore: FirebaseFirestore = FirebaseFirestore.getInstance(),
) {
    suspend fun getActiveCatalogProductById(id: String): ProductResponse? {
        require(Regex("[A-Za-z0-9_-]{1,128}").matches(id))
        val document = firestore.collection(PRODUCTS).document(id).get().await()
        if (!document.exists() || document.getString("status") != STATUS_ACTIVE) return null
        val product = document.toCatalogProduct() ?: return null
        return product.toProductResponse(loadVariants(document))
    }

    suspend fun getActiveCatalogProductsByIds(ids: List<String>): List<ProductResponse> =
        coroutineScope {
            require(ids.size <= 12 && ids.all { Regex("[A-Za-z0-9_-]{1,128}").matches(it) })
            ids.map { id -> async { getActiveCatalogProductById(id) } }
                .awaitAll().filterNotNull()
        }

    suspend fun getMarketingProductsByTarget(type: String, id: String): List<ProductResponse> {
        require(Regex("[A-Za-z0-9_-]{1,128}").matches(id))
        require(type == "CATEGORY" || type == "BRAND")
        return loadActiveCatalogProducts().filter { product ->
            if (type == "CATEGORY") product.categoryId == id else product.brandId == id
        }.take(100).map { it.toProductResponse() }
    }
    suspend fun getProducts(limit: Int = 30, skip: Int = 0): List<ProductResponse> {
        return try {
            val catalogProducts = loadActiveCatalogProducts()
            if (catalogProducts.isNotEmpty()) {
                catalogProducts
                    .sortedBy(CatalogProduct::sortOrder)
                    .window(limit, skip)
                    .map { it.toProductResponse() }
            } else if (BuildConfig.USE_OWN_CATALOG_ONLY) {
                emptyList()
            } else {
                loadLegacyProducts().ifEmpty {
                    RetrofitInstance.api.getProducts(limit, skip).products
                }
            }
        } catch (error: Exception) {
            if (BuildConfig.USE_OWN_CATALOG_ONLY) throw error
            RetrofitInstance.api.getProducts(limit, skip).products
        }
    }

    suspend fun getProductDetail(id: Int): ProductResponse {
        return try {
            val catalogDocument = firestore.collection(PRODUCTS)
                .whereEqualTo("status", STATUS_ACTIVE)
                .whereEqualTo("legacyId", id)
                .limit(1)
                .get()
                .await()
                .documents
                .firstOrNull()

            if (catalogDocument != null) {
                val product = catalogDocument.toCatalogProduct()
                if (product != null) {
                    val variants = loadVariants(catalogDocument)
                    val (verifiedAverage, verifiedCount) =
                        PublicReviewMapper.verifiedRating(catalogDocument.get("verifiedReviewRating"))
                    val reviewPage = loadPublicReviewPage(catalogDocument.id, null)
                    return product.toProductResponse(variants).copy(
                        reviews = reviewPage.reviews,
                        reviewPageCursor = reviewPage.cursor,
                        reviewHasMore = reviewPage.hasMore,
                        verifiedRatingCount = verifiedCount,
                        verifiedRatingAverage = verifiedAverage,
                    )
                }
            }

            if (BuildConfig.USE_OWN_CATALOG_ONLY) {
                throw NoSuchElementException("Product is unavailable")
            }
            loadLegacyProductDetail(id) ?: RetrofitInstance.api.getProductDetail(id)
        } catch (error: Exception) {
            if (BuildConfig.USE_OWN_CATALOG_ONLY) throw error
            RetrofitInstance.api.getProductDetail(id)
        }
    }

    data class PublicReviewPage(val reviews: List<ReviewResponse>, val cursor: String?,
        val hasMore: Boolean)

    suspend fun loadPublicReviewPage(productId: String, cursor: String?): PublicReviewPage {
        require(productId.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        require(cursor == null || cursor.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        val base = firestore.collection(PRODUCTS).document(productId).collection("reviews")
            .whereEqualTo("status", "PUBLISHED")
            .orderBy(com.google.firebase.firestore.FieldPath.documentId())
        val query = if (cursor == null) base else base.startAfter(cursor)
        val documents = query.limit(26).get().await().documents
        val page = documents.take(25)
        return PublicReviewPage(page.mapNotNull { document ->
            PublicReviewMapper.review(document.id, document.data.orEmpty())
        }, page.lastOrNull()?.id, documents.size > 25)
    }

    suspend fun getCategory(): List<CategoryApiResponse> {
        return try {
            val catalogCategories = firestore.collection(CATEGORIES)
                .whereEqualTo("active", true)
                .get()
                .await()
                .documents
                .mapNotNull { it.toCatalogCategory() }
                .sortedBy(CatalogCategory::sortOrder)

            if (catalogCategories.isNotEmpty()) {
                catalogCategories.map { it.toCategoryApiResponse() }
            } else if (BuildConfig.USE_OWN_CATALOG_ONLY) {
                emptyList()
            } else {
                loadLegacyCategories().ifEmpty { RetrofitInstance.api.getCategories() }
            }
        } catch (error: Exception) {
            if (BuildConfig.USE_OWN_CATALOG_ONLY) throw error
            RetrofitInstance.api.getCategories()
        }
    }

    suspend fun getProductByCategory(slug: String): List<ProductResponse> {
        return try {
            val query = if (slug == TOP_PICKS_CATEGORY) {
                activeProductsQuery().whereEqualTo("featured", true)
            } else {
                activeProductsQuery().whereEqualTo("categoryId", slug)
            }
            val catalogDocuments = query.get().await().documents
                .mapNotNull { document ->
                    document.toCatalogProduct()?.let { product -> document to product }
                }
                .sortedBy { it.second.sortOrder }

            if (catalogDocuments.isNotEmpty()) {
                coroutineScope {
                    catalogDocuments.map { (document, product) -> async {
                        product.toProductResponse(loadVariants(document))
                    } }.awaitAll()
                }
            } else if (BuildConfig.USE_OWN_CATALOG_ONLY) {
                emptyList()
            } else {
                loadLegacyProductsByCategory(slug).ifEmpty {
                    RetrofitInstance.api.getProductByCategory(slug).products
                }
            }
        } catch (error: Exception) {
            if (BuildConfig.USE_OWN_CATALOG_ONLY) throw error
            RetrofitInstance.api.getProductByCategory(slug).products
        }
    }

    suspend fun searchProducts(query: String, includeVariants: Boolean = true): List<ProductResponse> {
        return try {
            val catalogProducts = loadActiveCatalogProducts()
            if (catalogProducts.isNotEmpty()) {
                val normalizedQuery = query.trim()
                val matchedProducts = catalogProducts
                    .filter { product ->
                        product.name.contains(normalizedQuery, ignoreCase = true) ||
                            product.description.contains(normalizedQuery, ignoreCase = true) ||
                            product.tags.any { it.contains(normalizedQuery, ignoreCase = true) }
                    }
                    .sortedBy(CatalogProduct::sortOrder)
                if (!includeVariants) {
                    matchedProducts.map { it.toProductResponse() }
                } else coroutineScope {
                    matchedProducts.map { product -> async {
                        val variants = firestore.collection(PRODUCTS).document(product.documentId)
                            .collection(VARIANTS)
                            .whereEqualTo("active", true)
                            .get().await().documents
                            .mapNotNull { it.toCatalogVariant() }
                            .sortedBy(CatalogVariant::sortOrder)
                        product.toProductResponse(variants)
                    } }.awaitAll()
                }
            } else if (BuildConfig.USE_OWN_CATALOG_ONLY) {
                emptyList()
            } else {
                val legacyResults = loadLegacyProducts().filter { product ->
                    product.title.contains(query, ignoreCase = true) ||
                        product.description.contains(query, ignoreCase = true)
                }
                legacyResults.ifEmpty { RetrofitInstance.api.searchProducts(query).products }
            }
        } catch (error: Exception) {
            if (BuildConfig.USE_OWN_CATALOG_ONLY) throw error
            RetrofitInstance.api.searchProducts(query).products
        }
    }

    suspend fun getHomeCatalogContent(): HomeCatalogContent? {
        return try {
            val catalogProducts = loadActiveCatalogProducts()
                .sortedBy(CatalogProduct::sortOrder)
            if (catalogProducts.isEmpty()) return null

            val productResponses = catalogProducts.map { it.toProductResponse() }
            val responsesById = catalogProducts.associate { it.documentId to it.toProductResponse() }

            val featuredProducts = catalogProducts
                .filter(CatalogProduct::featured)
                .map { it.toProductResponse() }
            val newArrivals = catalogProducts
                .filter(CatalogProduct::newArrival)
                .map { it.toProductResponse() }

            val curatedSection = firestore.collection(HOME_SECTIONS)
                .whereEqualTo("active", true)
                .get()
                .await()
                .documents
                .firstOrNull { it.getString("type") == "CURATED_PRODUCTS" }

            val curatedProducts = if (curatedSection == null) {
                emptyList()
            } else {
                curatedSection.reference.collection(HOME_ITEMS)
                    .whereEqualTo("active", true)
                    .get()
                    .await()
                    .documents
                    .sortedBy { it.getLong("sortOrder") ?: Long.MAX_VALUE }
                    .mapNotNull { item -> responsesById[item.getString("productId")] }
            }

            val bannerUrls = firestore.collection(BANNERS)
                .whereEqualTo("active", true)
                .get()
                .await()
                .documents
                .sortedBy { it.getLong("sortOrder") ?: Long.MAX_VALUE }
                .mapNotNull { document ->
                    @Suppress("UNCHECKED_CAST")
                    val image = document.get("image") as? Map<String, Any?>
                    image?.get("url") as? String
                }

            HomeCatalogContent(
                products = if (curatedProducts.isNotEmpty()) curatedProducts else productResponses,
                allProducts = productResponses,
                featuredProducts = featuredProducts,
                newArrivals = newArrivals,
                banners = bannerUrls,
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun activeProductsQuery(): Query = firestore.collection(PRODUCTS)
        .whereEqualTo("status", STATUS_ACTIVE)

    private suspend fun loadActiveCatalogProducts(): List<CatalogProduct> =
        activeProductsQuery()
            .get()
            .await()
            .documents
            .mapNotNull { it.toCatalogProduct() }

    private suspend fun loadVariants(productDocument: DocumentSnapshot): List<CatalogVariant> =
        productDocument.reference.collection(VARIANTS)
            .whereEqualTo("active", true)
            .get()
            .await()
            .documents
            .mapNotNull { it.toCatalogVariant() }
            .sortedBy(CatalogVariant::sortOrder)

    private suspend fun loadLegacyProducts(): List<ProductResponse> =
        firestore.collection(PRODUCTS)
            .get()
            .await()
            .documents
            .mapNotNull { document -> runCatching { document.toObject(ProductResponse::class.java) }.getOrNull() }

    private suspend fun loadLegacyProductDetail(id: Int): ProductResponse? =
        firestore.collection(PRODUCTS)
            .whereEqualTo("id", id)
            .limit(1)
            .get()
            .await()
            .documents
            .firstOrNull()
            ?.let { document -> runCatching { document.toObject(ProductResponse::class.java) }.getOrNull() }

    private suspend fun loadLegacyCategories(): List<CategoryApiResponse> =
        firestore.collection(CATEGORIES)
            .get()
            .await()
            .documents
            .mapNotNull { document -> runCatching { document.toObject(CategoryApiResponse::class.java) }.getOrNull() }

    private suspend fun loadLegacyProductsByCategory(slug: String): List<ProductResponse> =
        firestore.collection(PRODUCTS)
            .whereEqualTo("category", slug)
            .get()
            .await()
            .documents
            .mapNotNull { document -> runCatching { document.toObject(ProductResponse::class.java) }.getOrNull() }

    private fun DocumentSnapshot.toCatalogProduct(): CatalogProduct? =
        CatalogDocumentMapper.product(id, data.orEmpty())

    private fun DocumentSnapshot.toCatalogVariant(): CatalogVariant? =
        CatalogDocumentMapper.variant(id, data.orEmpty())

    private fun DocumentSnapshot.toCatalogCategory(): CatalogCategory? =
        CatalogDocumentMapper.category(id, data.orEmpty())

    private fun <T> List<T>.window(limit: Int, skip: Int): List<T> {
        val safeLimit = limit.coerceAtLeast(0)
        val safeSkip = skip.coerceAtLeast(0)
        return if (safeSkip < size) drop(safeSkip).take(safeLimit) else take(safeLimit)
    }

    private companion object {
        const val PRODUCTS = "products"
        const val CATEGORIES = "categories"
        const val VARIANTS = "variants"
        const val STATUS_ACTIVE = "ACTIVE"
        const val TOP_PICKS_CATEGORY = "top-picks"
        const val BANNERS = "banners"
        const val HOME_SECTIONS = "homeSections"
        const val HOME_ITEMS = "items"
    }
}
