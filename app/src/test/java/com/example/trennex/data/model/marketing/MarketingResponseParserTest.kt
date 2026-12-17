package com.example.trennex.data.model.marketing

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.time.Instant
import com.example.trennex.ui.home.model.ProductModel

class MarketingResponseParserTest {
    private fun envelope(result: Map<String, Any?>) = mapOf(
        "schemaVersion" to 1, "result" to result)

    @Test fun `Home parses typed ordered banners and all reviewed sections`() {
        val home = MarketingResponseParser.home(envelope(mapOf(
            "serverTime" to "2026-12-12T00:00:00Z",
            "banners" to listOf(mapOf("id" to "second", "title" to "Sale",
                "altText" to "Seasonal sale banner", "sortOrder" to 2,
                "image" to mapOf("url" to "https://example.test/2.png"),
                "destination" to mapOf("type" to "PROMOTION", "id" to "campaign-1")),
                mapOf("id" to "first", "title" to "Story", "sortOrder" to 1,
                    "image" to mapOf("url" to "https://example.test/1.png",
                        "altText" to "Storefront story banner"),
                    "destination" to mapOf("type" to "DISPLAY_ONLY"))),
            "campaigns" to listOf(mapOf("id" to "campaign-1", "label" to "Flash",
                "kind" to "FLASH_SALE", "priority" to 1,
                "startAt" to "2026-12-12T00:00:00Z",
                "endAt" to "2026-12-12T01:00:00Z")),
            "homeSections" to listOf("FEATURED_PRODUCTS", "NEW_ARRIVALS",
                "CURATED_PRODUCTS", "FLASH_SALES", "PROMOTIONAL_COLLECTION")
                .mapIndexed { index, type -> mapOf("id" to "section-$index",
                    "title" to type, "type" to type, "sortOrder" to index,
                    "productIds" to listOf("product-1"), "campaignId" to null) }
        )))
        assertEquals(listOf("first", "second"), home.banners.map { it.id })
        assertEquals(listOf("Storefront story banner", "Seasonal sale banner"),
            home.banners.map { it.altText })
        assertEquals(MarketingDestinationType.PROMOTION, home.banners.last().destination.type)
        assertEquals(5, home.sections.size)
        assertEquals(Instant.parse("2026-12-12T01:00:00Z"), home.campaigns.single().endAt)
        assertEquals(emptyList<PublicCardPrice>(), home.prices)
    }

    @Test fun `quote and coupon preserve authoritative minor units`() {
        val quote = MarketingResponseParser.quote(envelope(mapOf(
            "pricingVersion" to 2, "baseSubtotalMinor" to 49900,
            "catalogMrpSavingsMinor" to 20000, "promotionDiscountMinor" to 4990,
            "totalMinor" to 44910, "serverTime" to "2026-12-12T00:00:00Z",
            "validUntil" to "2026-12-12T00:01:00Z", "lines" to listOf(mapOf(
                "key" to "product-1:variant-1", "baseMinor" to 49900,
                "catalogMrpSavingsMinor" to 20000, "promotionDiscountMinor" to 4990,
                "effectiveLineTotalMinor" to 44910, "campaignId" to "campaign-1",
                "campaignLabel" to "Flash", "campaignEndAt" to "2026-12-12T01:00:00Z")))))
        assertEquals(44910L, quote.totalMinor)
        assertEquals("Flash", quote.lines.single().campaignLabel)
        assertEquals(39900L, MarketingResponseParser.coupon(envelope(mapOf(
            "eligible" to true, "baseSubtotalMinor" to 49900,
            "totalMinor" to 39900, "discountMinor" to 10000,
            "validUntil" to "2026-12-12T00:01:00Z"))).totalMinor)
    }

    @Test fun `malformed and over limit responses fail closed`() {
        assertThrows(IllegalStateException::class.java) {
            MarketingResponseParser.home(envelope(mapOf("serverTime" to "2026-12-12T00:00:00Z",
                "banners" to emptyList<Any>(), "campaigns" to emptyList<Any>(),
                "homeSections" to List(13) { emptyMap<String, Any>() })))
        }
        assertEquals(listOf("product-1"), MarketingResponseParser.promotionPage(
            envelope(mapOf("productIds" to listOf("product-1")))).productIds)
    }

    @Test fun `managed banner rejects an invalid alternative description`() {
        assertThrows(IllegalStateException::class.java) {
            MarketingResponseParser.home(envelope(mapOf(
                "serverTime" to "2026-12-12T00:00:00Z",
                "banners" to listOf(mapOf("id" to "banner-1", "title" to "Sale",
                    "altText" to "", "sortOrder" to 0,
                    "image" to mapOf("url" to "https://example.test/1.png"),
                    "destination" to mapOf("type" to "DISPLAY_ONLY"))),
                "campaigns" to emptyList<Any>(), "homeSections" to emptyList<Any>()
            )))
        }
    }

    @Test fun `public prices parse for guests and card display never invents a discount`() {
        val page = MarketingResponseParser.promotionPage(envelope(mapOf(
            "serverTime" to "2026-12-12T00:00:00Z", "productIds" to listOf("prd_1"),
            "prices" to listOf(mapOf("productId" to "prd_1", "baseMinor" to 49900,
                "effectiveMinor" to 44910, "promotionDiscountMinor" to 4990,
                "campaignId" to "cmp_1", "validUntil" to "2026-12-12T00:01:00Z")))))
        val priced = ProductModel(1, null, "Product", 499.0, page.prices.single())
        assertEquals(44910L, priced.activePromotion()?.effectiveMinor)
        assertEquals(null, priced.copy(price = 500.0).activePromotion())
        assertEquals(null, priced.copy(publicPrice = page.prices.single().copy(
            validUntilElapsedMs = System.nanoTime() / 1_000_000 - 1)).activePromotion())
        assertEquals(null, priced.copy(publicPrice = null).activePromotion())
        assertThrows(IllegalArgumentException::class.java) {
            MarketingResponseParser.promotionPage(envelope(mapOf(
                "serverTime" to "2026-12-12T00:00:00Z", "productIds" to listOf("prd_1"),
                "prices" to listOf(mapOf("productId" to "prd_1", "baseMinor" to 49900,
                    "effectiveMinor" to 44910, "promotionDiscountMinor" to 0,
                    "campaignId" to "cmp_1", "validUntil" to "2026-12-12T00:01:00Z")))))
        }
    }
}
