package com.example.trennex.ui.profile.model

import com.google.firebase.Timestamp

data class OrderTrackingEvent(val sequence: Long, val type: String, val occurredAt: Timestamp)

data class OrderTracking(
    val status: String,
    val simulatedReference: String?,
    val events: List<OrderTrackingEvent>,
    val legacy: Boolean = false,
    val revision: Long = 0,
    val returnState: String? = null,
    val allowedResolutionActions: List<String> = emptyList(),
    val simulatedRefundStatus: String? = null,
    val simulatedRefundEligibleMinor: Long? = null,
)

object OrderTrackingContract {
    private val statuses = setOf(
        "CONFIRMED", "PACKED", "SHIPPED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"
    )
    private val events = statuses - "CONFIRMED" + setOf(
        "RETURN_REQUESTED", "RETURN_APPROVED", "RETURN_REJECTED", "RETURN_RECEIVED")

    fun statusLabel(value: String): String = if (value in statuses || value in events ||
        value in setOf("REQUESTED", "APPROVED", "REJECTED", "RECEIVED")) {
        value.split('_').joinToString(" ") { it.lowercase().replaceFirstChar(Char::uppercase) }
    } else "Status unavailable"

    fun event(sequence: Long?, type: String?, occurredAt: Timestamp?): OrderTrackingEvent? =
        if (sequence != null && sequence > 0 && type in events && occurredAt != null)
            OrderTrackingEvent(sequence, type!!, occurredAt) else null

    fun ordered(input: List<OrderTrackingEvent>): List<OrderTrackingEvent> =
        input.distinctBy { it.sequence }.sortedBy { it.sequence }
}
