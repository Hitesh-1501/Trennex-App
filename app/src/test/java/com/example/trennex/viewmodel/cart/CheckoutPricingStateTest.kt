package com.example.trennex.viewmodel.cart

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CheckoutPricingStateTest {
    @Test fun `cart change without a coupon has no coupon warning`() {
        val changed = CheckoutPricingState(message = "Old notice").invalidatedByCartChange()
        assertFalse(changed.couponNeedsRevalidation)
        assertNull(changed.couponCode)
        assertNull(changed.message)
    }

    @Test fun `cart change invalidates an applied coupon and its quote`() {
        val changed = CheckoutPricingState(couponCode = "WELCOME10").invalidatedByCartChange()
        assertTrue(changed.couponNeedsRevalidation)
        assertNull(changed.couponCode)
        assertNull(changed.totalMinor)
    }
}
