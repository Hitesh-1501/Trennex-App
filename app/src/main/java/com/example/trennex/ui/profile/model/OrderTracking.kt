package com.example.trennex.ui.profile.model

import com.google.firebase.Timestamp

data class OrderTrackingEvent(val sequence: Long, val type: String, val occurredAt: Timestamp)

data class OrderTracking(
    val status: String,
    val simulatedReference: String?,
    val events: List<OrderTrackingEvent>,
    val legacy: Boolean = false
)

object OrderTrackingContract {
    private val statuses = setOf(
        "CONFIRMED", "PACKED", "SHIPPED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"
    )
    private val events = statuses - "CONFIRMED"

    fun statusLabel(value: String): String = if (value in statuses) {
        value.split('_').joinToString(" ") { it.lowercase().replaceFirstChar(Char::uppercase) }
    } else "Status unavailable"

    fun event(sequence: Long?, type: String?, occurredAt: Timestamp?): OrderTrackingEvent? =
        if (sequence != null && sequence > 0 && type in events && occurredAt != null)
            OrderTrackingEvent(sequence, type!!, occurredAt) else null

    fun ordered(input: List<OrderTrackingEvent>): List<OrderTrackingEvent> =
        input.distinctBy { it.sequence }.sortedBy { it.sequence }
}
