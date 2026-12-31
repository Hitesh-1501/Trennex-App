package com.example.trennex.ui.profile

import com.example.trennex.ui.profile.model.OrderTrackingContract
import com.example.trennex.ui.profile.model.PendingOrderResolution
import com.google.firebase.Timestamp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OrderTrackingContractTest {
    @Test fun statusLabelsAreBounded() {
        assertEquals("Out For Delivery", OrderTrackingContract.statusLabel("OUT_FOR_DELIVERY"))
        assertEquals("Cancelled", OrderTrackingContract.statusLabel("CANCELLED"))
        assertEquals("Return Requested", OrderTrackingContract.statusLabel("RETURN_REQUESTED"))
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

    @Test fun resolutionRequestRetainsExactIdentityAndOnlyReasonCode() {
        val value = PendingOrderResolution("ord_1", "REQUEST_RETURN", "DAMAGED", 5,
            "op_1234567890")
        assertEquals(mapOf("orderId" to "ord_1", "action" to "REQUEST_RETURN",
            "reasonCode" to "DAMAGED", "expectedRevision" to 5L,
            "operationId" to "op_1234567890"), value.payload())
    }
}
