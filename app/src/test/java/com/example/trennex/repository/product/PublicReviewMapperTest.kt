package com.example.trennex.repository.product

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PublicReviewMapperTest {
    private val id = "vr_" + "a".repeat(40)

    @Test fun pageAppendPreservesOrderAndRejectsDuplicateRows() {
        val first = PublicReviewMapper.review("legacy_1", mapOf("status" to "PUBLISHED",
            "rating" to 4L, "comment" to "First"))!!
        val second = PublicReviewMapper.review(id, mapOf("status" to "PUBLISHED",
            "rating" to 5L, "comment" to "Second", "verifiedPurchase" to true))!!
        assertEquals(listOf("legacy_1", id),
            PublicReviewMapper.appendDistinct(listOf(first), listOf(first, second, second)).map { it.id })
    }

    @Test fun approvedProjectionDisplaysVerifiedLabelWithoutPrivateIdentity() {
        val review = PublicReviewMapper.review(id, mapOf("status" to "PUBLISHED",
            "rating" to 5L, "comment" to "Good", "verifiedPurchase" to true))!!
        assertTrue(review.verifiedPurchase)
        assertEquals("Verified Customer · Verified purchase", review.reviewerName)
        assertEquals("Good", review.comment)
    }

    @Test fun pendingRejectedAndHiddenReviewsDoNotMap() {
        for (state in listOf("PENDING", "REJECTED", "HIDDEN"))
            assertNull(PublicReviewMapper.review(id, mapOf("status" to state,
                "rating" to 5L, "comment" to "Private")))
    }

    @Test fun legacyPublicReviewRemainsUnverified() {
        val review = PublicReviewMapper.review("legacy_1", mapOf("status" to "PUBLISHED",
            "rating" to 4L, "comment" to "Nice", "reviewerName" to "Buyer"))!!
        assertFalse(review.verifiedPurchase)
        assertEquals("Buyer", review.reviewerName)
    }

    @Test fun verifiedAggregateRequiresExactIntegerEvidence() {
        assertEquals(4.0 to 2, PublicReviewMapper.verifiedRating(mapOf(
            "schemaVersion" to 1L, "sum" to 8L, "count" to 2L, "average" to 4.0)))
        assertEquals(0.0 to 0, PublicReviewMapper.verifiedRating(mapOf(
            "schemaVersion" to 1L, "sum" to 8L, "count" to 2L, "average" to 4.5)))
        assertEquals(0.0 to 0, PublicReviewMapper.verifiedRating(mapOf(
            "schemaVersion" to 1L, "sum" to 5L, "count" to Long.MAX_VALUE,
            "average" to 5.0)))
    }
}
