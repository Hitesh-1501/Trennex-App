package com.example.trennex.config

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OrderFeatureAvailabilityTest {
    @Test fun `C6 staging does not request undeployed C7 services`() {
        assertFalse(OrderFeatureAvailability.supportsC7("staging", false))
        assertFalse(OrderFeatureAvailability.supportsC7("release", false))
        assertFalse(OrderFeatureAvailability.supportsC7("debug", false))
    }

    @Test fun `demo emulator and dedicated C7 build retain order features`() {
        assertTrue(OrderFeatureAvailability.supportsC7("demo", true))
        assertTrue(OrderFeatureAvailability.supportsC7("debug", true))
        assertTrue(OrderFeatureAvailability.supportsC7("c7Staging", false))
    }
}
