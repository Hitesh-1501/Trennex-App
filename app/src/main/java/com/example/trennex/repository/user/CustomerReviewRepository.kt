package com.example.trennex.repository.user

import com.example.trennex.ui.profile.model.CustomerReviewContract
import com.example.trennex.ui.profile.model.CustomerReviewEligibility
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.Source
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.tasks.await

data class PurchasedReviewItem(val id: String, val name: String)

class CustomerReviewRepository {
    private val auth = FirebaseAuth.getInstance()
    private val firestore = FirebaseFirestore.getInstance()
    private val functions = FirebaseFunctions.getInstance("asia-south1")

    private fun actor(): String = auth.currentUser?.uid ?: error("Sign in to review this purchase")
    private fun envelope(raw: Any?): Any? {
        val value = raw as? Map<*, *> ?: error("Review service unavailable")
        require((value["schemaVersion"] as? Number)?.toInt() == 1)
        return value["result"]
    }
    suspend fun items(orderId: String): List<PurchasedReviewItem> {
        require(orderId.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        val uid = actor()
        val order = firestore.collection("orders").document(orderId).get(Source.SERVER).await()
        require(order.exists() && order.getString("userId") == uid && actor() == uid)
        val snapshot = firestore.collection("orders").document(orderId).collection("items")
            .orderBy(com.google.firebase.firestore.FieldPath.documentId(), Query.Direction.ASCENDING)
            .limit(51).get(Source.SERVER).await()
        require(snapshot.size() in 1..50 && actor() == uid)
        return snapshot.documents.map { PurchasedReviewItem(it.id,
            it.getString("name")?.take(200) ?: "Purchased item") }
    }
    suspend fun eligibility(orderId: String, itemId: String): CustomerReviewEligibility {
        val uid = actor()
        val raw = functions.getHttpsCallable("getCustomerReviewEligibility")
            .call(mapOf("orderId" to orderId, "itemId" to itemId)).await().data
        require(actor() == uid)
        return CustomerReviewContract.eligibility(envelope(raw))
    }
    suspend fun orderEligibility(orderId: String, itemIds: List<String>): Map<String, CustomerReviewEligibility> {
        require(orderId.matches(Regex("[A-Za-z0-9_-]{1,128}")))
        val uid = actor()
        val raw = functions.getHttpsCallable("getCustomerOrderReviewEligibility")
            .call(mapOf("orderId" to orderId)).await().data
        require(actor() == uid)
        return CustomerReviewContract.orderEligibility(envelope(raw), orderId, itemIds)
    }
    suspend fun submit(payload: Map<String, Any>): Any? {
        val uid = actor()
        val raw = functions.getHttpsCallable("submitCustomerReview").call(payload).await().data
        require(actor() == uid)
        return envelope(raw)
    }
    suspend fun reconcile(operationId: String): Any? {
        val uid = actor()
        val raw = functions.getHttpsCallable("reconcileCustomerReviewSubmission")
            .call(mapOf("operationId" to operationId)).await().data
        require(actor() == uid)
        return envelope(raw)
    }
}
