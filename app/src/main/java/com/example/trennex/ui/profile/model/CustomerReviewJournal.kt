package com.example.trennex.ui.profile.model

import android.content.Context
import com.google.firebase.FirebaseApp
import org.json.JSONObject

data class PendingCustomerReview(val orderId: String, val itemId: String, val operationId: String)

/** No review text is persisted. Restored attempts can only reconcile, never resubmit. */
class CustomerReviewJournal(context: Context) {
    private val prefs = context.getSharedPreferences("c76_review_operations", Context.MODE_PRIVATE)
    private fun key(uid: String, orderId: String, itemId: String): String {
        val project = FirebaseApp.getInstance().options.projectId ?: error("Project unavailable")
        require(listOf(uid, orderId, itemId).all { it.matches(Regex("[A-Za-z0-9_-]{1,128}")) })
        return "$project:$uid:$orderId:$itemId"
    }
    fun read(uid: String, orderId: String, itemId: String): PendingCustomerReview? {
        val raw = prefs.getString(key(uid, orderId, itemId), null) ?: return null
        val data = JSONObject(raw)
        val pending = PendingCustomerReview(data.getString("orderId"),
            data.getString("itemId"), data.getString("operationId"))
        require(pending.orderId == orderId && pending.itemId == itemId
            && pending.operationId.matches(Regex("[A-Za-z0-9_-]{10,128}")))
        return pending
    }
    fun write(uid: String, pending: PendingCustomerReview): Boolean {
        val key = key(uid, pending.orderId, pending.itemId)
        if (prefs.contains(key)) return false
        val json = JSONObject().put("orderId", pending.orderId)
            .put("itemId", pending.itemId).put("operationId", pending.operationId)
        return prefs.edit().putString(key, json.toString()).commit()
    }
    fun remove(uid: String, orderId: String, itemId: String): Boolean =
        prefs.edit().remove(key(uid, orderId, itemId)).commit()
}
