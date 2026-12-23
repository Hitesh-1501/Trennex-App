package com.example.trennex.ui.profile

import com.example.trennex.ui.profile.model.OrderTrackingContract
import com.google.firebase.Timestamp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OrderTrackingContractTest {
    @Test fun statusLabelsAreBounded() {
        assertEquals("Out For Delivery", OrderTrackingContract.statusLabel("OUT_FOR_DELIVERY"))
        assertEquals("Status unavailable", OrderTrackingContract.statusLabel("CANCELLED"))
    }

    @Test fun invalidAndDuplicateEventsAreNotPresentedAsProgress() {
        val time = Timestamp(100, 0)
        assertNull(OrderTrackingContract.event(0, "SHIPPED", time))
        assertNull(OrderTrackingContract.event(1, "CONFIRMED", time))
        assertNull(OrderTrackingContract.event(2, "DELIVERED", null))
        val later = OrderTrackingContract.event(2, "SHIPPED", time)!!
        val earlier = OrderTrackingContract.event(1, "PACKED", time)!!
        assertEquals(listOf(earlier, later), OrderTrackingContract.ordered(listOf(later, earlier, earlier)))
    }
}
