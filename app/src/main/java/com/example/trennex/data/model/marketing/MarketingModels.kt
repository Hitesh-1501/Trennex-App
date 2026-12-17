package com.example.trennex.data.model.marketing

import java.time.Instant

enum class MarketingDestinationType { PRODUCT, CATEGORY, BRAND, PROMOTION, DISPLAY_ONLY }
data class MarketingDestination(val type: MarketingDestinationType, val id: String?)
data class MarketingBanner(
    val id: String, val title: String, val imageUrl: String, val altText: String,
    val sortOrder: Int, val destination: MarketingDestination,
)
data class MarketingCampaign(
    val id: String, val label: String, val kind: String,
    val priority: Int, val startAt: Instant?, val endAt: Instant?,
)
data class MarketingSection(
    val id: String, val title: String, val type: String,
    val sortOrder: Int, val productIds: List<String>, val campaignId: String?,
)
data class PublicCardPrice(
    val productId: String, val baseMinor: Long, val effectiveMinor: Long,
    val promotionDiscountMinor: Long, val campaignId: String?,
    val validUntilElapsedMs: Long,
) {
    fun isCurrent() = System.nanoTime() / 1_000_000 < validUntilElapsedMs
}
data class HomeMarketing(
    val banners: List<MarketingBanner>, val campaigns: List<MarketingCampaign>,
    val sections: List<MarketingSection>, val serverTime: Instant,
    val prices: List<PublicCardPrice>,
)
data class CheckoutQuoteLine(
    val key: String, val baseMinor: Long, val catalogMrpSavingsMinor: Long,
    val promotionDiscountMinor: Long, val effectiveLineTotalMinor: Long,
    val campaignId: String?, val campaignLabel: String?, val campaignEndAt: Instant?,
)
data class CheckoutQuote(
    val baseSubtotalMinor: Long, val catalogMrpSavingsMinor: Long,
    val promotionDiscountMinor: Long, val totalMinor: Long,
    val validUntil: Instant, val serverTime: Instant,
    val lines: List<CheckoutQuoteLine>,
)
data class CouponPreview(
    val eligible: Boolean, val totalMinor: Long? = null,
    val discountMinor: Long? = null, val validUntil: Instant? = null,
)
data class PromotionPage(val productIds: List<String>, val nextCursor: String?,
    val prices: List<PublicCardPrice>)

object MarketingResponseParser {
    private val idPattern = Regex("[A-Za-z0-9_-]{1,128}")
    private fun Any?.map() = this as? Map<*, *> ?: error("Invalid marketing response")
    private fun Map<*, *>.string(key: String) = (this[key] as? String)
        ?.takeIf(String::isNotBlank) ?: error("Invalid $key")
    private fun Map<*, *>.id(key: String) = string(key).also { require(idPattern.matches(it)) }
    private fun Map<*, *>.long(key: String): Long {
        val raw = this[key] as? Number ?: error("Invalid $key")
        val value = raw.toLong()
        require(value >= 0 && value <= 1_000_000_000_000L &&
            raw.toDouble().isFinite() && raw.toDouble() == value.toDouble()) {
            "Invalid $key"
        }
        return value
    }
    private fun Map<*, *>.items(key: String, max: Int) = (this[key] as? List<*>)
        ?.takeIf { it.size <= max } ?: error("Invalid $key")
    private fun Map<*, *>.instant(key: String) = when (val raw = this[key]) {
        null -> null
        is String -> Instant.parse(raw)
        else -> error("Invalid $key")
    }
    private fun envelope(raw: Any?): Map<*, *> {
        val outer = raw.map()
        require(outer.long("schemaVersion") == 1L)
        return outer["result"].map()
    }
    private fun prices(data: Map<*, *>, ids: Set<String>?, max: Int,
        serverTime: Instant): List<PublicCardPrice> {
        val rows = data["prices"] ?: return emptyList()
        val values = (rows as? List<*>)?.takeIf { it.size <= max } ?: error("Invalid prices")
        val received = System.nanoTime() / 1_000_000
        val parsed = values.map { value ->
            val row = value.map()
            val id = row.id("productId")
            require(ids == null || id in ids)
            val base = row.long("baseMinor")
            val effective = row.long("effectiveMinor")
            val discount = row.long("promotionDiscountMinor")
            val campaignId = (row["campaignId"] as? String)?.also { require(idPattern.matches(it)) }
            val expiry = row.instant("validUntil") ?: error("Missing price expiry")
            require(base > 0 && effective > 0 && base - discount == effective &&
                (discount > 0) == (campaignId != null) && expiry.isAfter(serverTime) &&
                expiry.toEpochMilli() - serverTime.toEpochMilli() <= 60_000)
            PublicCardPrice(id, base, effective, discount, campaignId,
                received + (expiry.toEpochMilli() - serverTime.toEpochMilli()))
        }
        require(parsed.map { it.productId }.distinct().size == parsed.size)
        return parsed
    }
    fun home(raw: Any?): HomeMarketing {
        val data = envelope(raw)
        val banners = data.items("banners", 5).map { value ->
            val row = value.map()
            val destination = row["destination"].map()
            val type = MarketingDestinationType.valueOf(destination.string("type"))
            val id = if (type == MarketingDestinationType.DISPLAY_ONLY) null
                else destination.id("id")
            val title = row.string("title")
            val imageData = row["image"].map()
            val image = imageData.string("url")
            require(image.startsWith("https://"))
            val altText = if (row.containsKey("altText")) {
                row.string("altText").also { require(it.length <= 240) }
            } else when (val legacyAlt = imageData["altText"]) {
                null -> title
                is String -> legacyAlt.takeIf { it.isNotBlank() && it.length <= 240 } ?: title
                else -> error("Invalid banner alternative text")
            }
            MarketingBanner(row.id("id"), title, image, altText,
                row.long("sortOrder").toInt(), MarketingDestination(type, id))
        }
        val campaigns = data.items("campaigns", 20).map { value ->
            val row = value.map()
            val kind = row.string("kind")
            require(kind in setOf("FLASH_SALE", "SEASONAL", "STANDARD"))
            MarketingCampaign(row.id("id"), row.string("label"), kind,
                row.long("priority").toInt(), row.instant("startAt"), row.instant("endAt"))
        }
        val sections = data.items("homeSections", 12).map { value ->
            val row = value.map()
            val type = row.string("type")
            require(type in setOf("FEATURED_PRODUCTS", "NEW_ARRIVALS",
                "CURATED_PRODUCTS", "FLASH_SALES", "PROMOTIONAL_COLLECTION"))
            MarketingSection(row.id("id"), row.string("title"), type,
                row.long("sortOrder").toInt(), row.items("productIds", 12).map { id ->
                    (id as? String)?.takeIf(idPattern::matches) ?: error("Invalid product ID")
                }, (row["campaignId"] as? String)?.also { require(idPattern.matches(it)) })
        }
        require(banners.map { it.id }.distinct().size == banners.size &&
            sections.map { it.id }.distinct().size == sections.size)
        val serverTime = data.instant("serverTime") ?: error("Missing server time")
        return HomeMarketing(banners.sortedWith(compareBy({ it.sortOrder }, { it.id })),
            campaigns, sections.sortedWith(compareBy({ it.sortOrder }, { it.id })),
            serverTime, prices(data, null, 244, serverTime))
    }
    fun quote(raw: Any?): CheckoutQuote {
        val data = envelope(raw)
        require(data.long("pricingVersion") == 2L)
        val parsed = CheckoutQuote(data.long("baseSubtotalMinor"),
            data.long("catalogMrpSavingsMinor"), data.long("promotionDiscountMinor"),
            data.long("totalMinor"), data.instant("validUntil") ?: error("Missing expiry"),
            data.instant("serverTime") ?: error("Missing time"),
            data.items("lines", 50).map { value ->
                val row = value.map()
                CheckoutQuoteLine(row.string("key"), row.long("baseMinor"),
                    row.long("catalogMrpSavingsMinor"), row.long("promotionDiscountMinor"),
                    row.long("effectiveLineTotalMinor"), row["campaignId"] as? String,
                    row["campaignLabel"] as? String, row.instant("campaignEndAt"))
            })
        require(parsed.lines.isNotEmpty() &&
            parsed.lines.sumOf { it.baseMinor } == parsed.baseSubtotalMinor &&
            parsed.lines.sumOf { it.catalogMrpSavingsMinor } == parsed.catalogMrpSavingsMinor &&
            parsed.lines.sumOf { it.promotionDiscountMinor } == parsed.promotionDiscountMinor &&
            parsed.lines.sumOf { it.effectiveLineTotalMinor } == parsed.totalMinor &&
            parsed.lines.all { it.baseMinor - it.promotionDiscountMinor == it.effectiveLineTotalMinor })
        return parsed
    }
    fun coupon(raw: Any?): CouponPreview {
        val data = envelope(raw)
        val eligible = data["eligible"] as? Boolean ?: error("Invalid coupon response")
        if (!eligible) return CouponPreview(false)
        val base = data.long("baseSubtotalMinor")
        val total = data.long("totalMinor")
        val discount = data.long("discountMinor")
        require(base - discount == total)
        return CouponPreview(true, total, discount,
            data.instant("validUntil") ?: error("Missing expiry"))
    }
    fun promotionPage(raw: Any?): PromotionPage {
        val data = envelope(raw)
        val ids = data.items("productIds", 12).map { value ->
            (value as? String)?.takeIf(idPattern::matches) ?: error("Invalid product ID")
        }
        val serverTime = data.instant("serverTime")
        require(data["prices"] == null || serverTime != null)
        return PromotionPage(ids, (data["nextCursor"] as? String)?.takeIf { it.length <= 2048 },
            if (serverTime == null) emptyList() else prices(data, ids.toSet(), 12, serverTime))
    }
}
