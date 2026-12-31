package com.example.trennex.ui.profile

import com.example.trennex.ui.profile.model.CustomerReviewContract
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CustomerReviewContractTest {
    @org.junit.Test fun batchEligibilityRejectsMissingAndDuplicateItems() {
        val entry = mapOf("itemId" to "1", "name" to "Saree", "eligible" to true,
            "reason" to null, "review" to null)
        assertTrue(CustomerReviewContract.orderEligibility(mapOf("items" to listOf(entry)),
            "ord_1", listOf("1")).getValue("1").eligible)
        assertFails { CustomerReviewContract.orderEligibility(mapOf("items" to listOf(entry, entry)),
            "ord_1", listOf("1", "2")) }
        assertFails { CustomerReviewContract.orderEligibility(mapOf("items" to emptyList<Any>()),
            "ord_1", listOf("1")) }
        assertTrue(!CustomerReviewContract.orderEligibility(mapOf("items" to emptyList<Any>(),
            "reason" to "NOT_ELIGIBLE"), "ord_1", listOf("1")).getValue("1").eligible)
    }
    @Test fun contentNormalizesAndRejectsInvalidInput() {
        assertEquals("Nice" to "Good item", CustomerReviewContract.content(5,
            " Nice ", " Good\n item "))
        for (rating in listOf(0, 6)) assertFails { CustomerReviewContract.content(rating, "", "Good") }
        assertFails { CustomerReviewContract.content(5, "", " ") }
        assertFails { CustomerReviewContract.content(5, "", "<script>") }
        assertFails { CustomerReviewContract.content(5, "", "x".repeat(2001)) }
    }
    @Test fun eligibilityAndPendingReviewAreStrict() {
        val raw = mapOf("reviewId" to "vr_${"a".repeat(40)}", "orderId" to "ord_1",
            "itemId" to "1", "rating" to 4, "title" to "Great", "text" to "Works",
            "moderationStatus" to "PENDING", "revision" to 1)
        val state = CustomerReviewContract.eligibility(mapOf("eligible" to false,
            "reason" to "ALREADY_REVIEWED", "review" to raw))
        assertFalse(state.eligible)
        assertEquals("PENDING", state.review?.moderationStatus)
        assertTrue(CustomerReviewContract.eligibility(mapOf("eligible" to true,
            "reason" to null, "review" to null)).eligible)
        assertFails { CustomerReviewContract.review(raw + ("rating" to 4.5)) }
        assertFails { CustomerReviewContract.review(raw + ("moderationStatus" to "PUBLIC")) }
        assertFails { CustomerReviewContract.committed(raw + ("revision" to 2), "ord_1", "1") }
    }
    private fun assertFails(action: () -> Unit) {
        try { action(); throw AssertionError("Expected invalid review data") }
        catch (_: IllegalArgumentException) { }
        catch (_: IllegalStateException) { }
    }
}
