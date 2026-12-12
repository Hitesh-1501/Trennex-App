package com.example.trennex.data.model.marketing

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.time.Instant

class MarketingResponseParserTest {
    private fun envelope(result: Map<String, Any?>) = mapOf(
        "schemaVersion" to 1, "result" to result)

    @Test fun `Home parses typed ordered banners and all reviewed sections`() {
        val home = MarketingResponseParser.home(envelope(mapOf(
            "serverTime" to "2026-12-12T00:00:00Z",
            "banners" to listOf(mapOf("id" to "second", "title" to "Sale",
                "sortOrder" to 2, "image" to mapOf("url" to "https://example.test/2.png"),
                "destination" to mapOf("type" to "PROMOTION", "id" to "campaign-1")),
                mapOf("id" to "first", "title" to "Story", "sortOrder" to 1,
                    "image" to mapOf("url" to "https://example.test/1.png"),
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
        assertEquals(MarketingDestinationType.PROMOTION, home.banners.last().destination.type)
        assertEquals(5, home.sections.size)
        assertEquals(Instant.parse("2026-12-12T01:00:00Z"), home.campaigns.single().endAt)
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
}
