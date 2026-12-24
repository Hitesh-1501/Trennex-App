package com.example.trennex.ui.profile.model

import android.content.Context
import com.google.firebase.FirebaseApp
import org.json.JSONObject

data class PendingOrderResolution(
    val orderId: String,
    val action: String,
    val reasonCode: String,
    val expectedRevision: Long,
    val operationId: String,
) {
    fun payload(): Map<String, Any> = mapOf(
        "orderId" to orderId, "action" to action, "reasonCode" to reasonCode,
        "expectedRevision" to expectedRevision, "operationId" to operationId)
}

/** A private, project and actor bound exact-request journal. No free text or customer data. */
class OrderResolutionJournal(context: Context) {
    private val prefs = context.getSharedPreferences("c75_order_resolution", Context.MODE_PRIVATE)
    private fun key(uid: String, orderId: String): String {
        val project = FirebaseApp.getInstance().options.projectId ?: error("Firebase project unavailable")
        require(uid.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        require(orderId.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        return "$project:$uid:$orderId"
    }
    fun read(uid: String, orderId: String): PendingOrderResolution? {
        val raw = prefs.getString(key(uid, orderId), null) ?: return null
        val json = JSONObject(raw)
        val item = PendingOrderResolution(json.getString("orderId"), json.getString("action"),
            json.getString("reasonCode"), json.getLong("expectedRevision"),
            json.getString("operationId"))
        require(item.orderId == orderId && item.action in setOf("CANCEL_ORDER", "REQUEST_RETURN")
            && item.reasonCode in setOf("CHANGED_MIND", "ORDER_MISTAKE", "OTHER",
                "DAMAGED", "WRONG_ITEM", "NOT_AS_DESCRIBED")
            && item.expectedRevision in 0..8
            && item.operationId.matches(Regex("[A-Za-z0-9_-]{10,128}"))) {
            "Invalid pending order operation"
        }
        return item
    }
    fun write(uid: String, item: PendingOrderResolution): Boolean {
        val key = key(uid, item.orderId)
        if (prefs.contains(key)) return false
        if (prefs.all.keys.count { it.startsWith(key.substringBeforeLast(':') + ":") } >= 20)
            return false
        val json = JSONObject().put("orderId", item.orderId).put("action", item.action)
            .put("reasonCode", item.reasonCode).put("expectedRevision", item.expectedRevision)
            .put("operationId", item.operationId)
        return prefs.edit().putString(key, json.toString()).commit()
    }
    fun remove(uid: String, orderId: String): Boolean =
        prefs.edit().remove(key(uid, orderId)).commit()
}
