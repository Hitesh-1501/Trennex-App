package com.example.trennex.repository.user

import com.example.trennex.ui.profile.model.OrderModel
import com.example.trennex.ui.profile.model.OrderTracking
import com.example.trennex.ui.profile.model.OrderTrackingContract
import com.example.trennex.analytics.AnalyticsItem
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.Source
import com.google.firebase.firestore.SetOptions
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.tasks.await

class UserRepository {
    private val firestore = FirebaseFirestore.getInstance()
    private val auth = FirebaseAuth.getInstance()
    private val functions = FirebaseFunctions.getInstance("asia-south1")

    fun getUserId(): String? = auth.currentUser?.uid

    /** Server-owned order and bounded immutable event history. Rules enforce ownership again. */
    suspend fun getOrderTracking(orderId: String): OrderTracking {
        require(orderId.matches(Regex("^[A-Za-z0-9_-]{1,128}$")))
        val uid = getUserId() ?: error("Sign in to view tracking")
        val current = try {
            firestore.collection("orders").document(orderId).get(Source.SERVER).await()
        } catch (error: com.google.firebase.firestore.FirebaseFirestoreException) {
            if (error.code != com.google.firebase.firestore.FirebaseFirestoreException.Code.PERMISSION_DENIED) throw error
            null
        }
        if (current == null || !current.exists()) {
            val legacy = firestore.collection("users").document(uid).collection("orders")
                .document(orderId).get(Source.SERVER).await()
            require(legacy.exists() && getUserId() == uid) { "Order unavailable" }
            return OrderTracking(legacy.getString("status") ?: "", null, emptyList(), legacy = true)
        }
        require(current.getString("userId") == uid && getUserId() == uid) { "Order unavailable" }
        val shipment = current.get("shipment") as? Map<*, *>
        val reference = (shipment?.get("reference") as? String)?.takeIf {
            shipment["simulated"] == true && it.matches(Regex("^SIM-[A-F0-9]{16}$"))
        }
        val snapshot = firestore.collection("orders").document(orderId).collection("events")
            .orderBy("sequence", Query.Direction.ASCENDING).limit(9).get(Source.SERVER).await()
        require(getUserId() == uid) { "Order access changed" }
        val revision = current.getLong("revision") ?: 0L
        require(revision in 0..8 && snapshot.size() == revision.toInt()) { "Order history unavailable" }
        val events = snapshot.documents.mapIndexed { index, doc ->
            val event = OrderTrackingContract.event(doc.getLong("sequence"), doc.getString("type"), doc.getTimestamp("occurredAt"))
                ?: error("Order history unavailable")
            require(event.sequence == index + 1L) { "Order history unavailable" }
            event
        }
        val response = functions.getHttpsCallable("getCustomerOrderResolution")
            .call(mapOf("orderId" to orderId)).await().data as? Map<*, *>
            ?: error("Order resolution unavailable")
        require(response["schemaVersion"] == 1L || response["schemaVersion"] == 1) {
            "Order resolution unavailable"
        }
        val result = response["result"] as? Map<*, *> ?: error("Order resolution unavailable")
        require(result["orderId"] == orderId && (result["revision"] as? Number)?.toLong() == revision
            && result["status"] == current.getString("status") && getUserId() == uid) {
            "Order changed; refresh tracking"
        }
        val actions = (result["allowedActions"] as? List<*>)?.map {
            it as? String ?: error("Invalid order action")
        } ?: error("Order resolution unavailable")
        require(actions.all { it == "CANCEL_ORDER" || it == "REQUEST_RETURN" }) {
            "Invalid order action"
        }
        val refund = result["simulatedRefund"] as? Map<*, *>
        return OrderTracking(current.getString("status") ?: "", reference,
            OrderTrackingContract.ordered(events), revision = revision,
            returnState = result["returnState"] as? String,
            allowedResolutionActions = actions,
            simulatedRefundStatus = refund?.get("status") as? String,
            simulatedRefundEligibleMinor = (refund?.get("eligibleMinor") as? Number)?.toLong())
    }

    suspend fun resolveCustomerOrder(request: Map<String, Any>): Map<*, *> =
        (functions.getHttpsCallable("resolveCustomerOrder").call(request).await().data as? Map<*, *>)
            ?: error("Order resolution response unavailable")

    suspend fun reconcileCustomerOrder(operationId: String): Map<*, *> =
        (functions.getHttpsCallable("reconcileCustomerOrderResolution")
            .call(mapOf("operationId" to operationId)).await().data as? Map<*, *>)
            ?: error("Order recovery response unavailable")

    suspend fun getUserName(): String {
        val uid = getUserId() ?: return "Guest User"
        return try {
            val snapshot = firestore.collection("users").document(uid).get().await()
            snapshot.getString("name").orEmpty().trim().ifBlank { "Guest User" }
        } catch (e: Exception) {
            "Guest User"
        }
    }

    suspend fun getUserDetails(): Map<String, String>? {
        val uid = getUserId() ?: return null
        return try {
            val snapshot = firestore.collection("users").document(uid).get().await()
            mapOf(
                "name" to snapshot.getString("name").orEmpty(),
                "phone" to snapshot.getString("phone").orEmpty()
            )
        } catch (e: Exception) {
            null
        }
    }

    fun observeSavedAddresses(): Flow<List<AddressEntity>> = callbackFlow {
        val uid = getUserId()
        if (uid == null) {
            trySend(emptyList())
            close()
            return@callbackFlow
        }

        val listener = firestore.collection("users")
            .document(uid)
            .collection("savedAddresses")
            .orderBy("createdAt", Query.Direction.DESCENDING)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    close(error)
                    return@addSnapshotListener
                }
                val addresses = snapshot?.documents?.mapNotNull { doc ->
                    val address = doc.getString("address").orEmpty()
                    if (address.isBlank()) null
                    else AddressEntity(
                        id = doc.id,
                        userName = doc.getString("userName").orEmpty(),
                        flatNo = doc.getString("flatNo").orEmpty(),
                        address = address,
                        mobile = doc.getString("mobile").orEmpty(),
                        latitude = doc.getDouble("latitude") ?: 0.0,
                        longitude = doc.getDouble("longitude") ?: 0.0,
                        placeName = doc.getString("placeName").orEmpty(),
                        addressType = doc.getString("addressType") ?: "Home"
                    )
                } ?: emptyList()
                trySend(addresses)
            }
        awaitClose { listener.remove() }
    }

    fun observeSelectedAddressId(): Flow<String?> = callbackFlow {
        val uid = getUserId()
        if (uid == null) {
            trySend(null)
            close()
            return@callbackFlow
        }
        val listener = firestore.collection("users").document(uid)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    close(error)
                    return@addSnapshotListener
                }
                trySend(snapshot?.getString("selectedAddressId"))
            }
        awaitClose { listener.remove() }
    }

    suspend fun getSelectedAddressId(): String? {
        val uid = getUserId() ?: return null
        return try {
            val snapshot = firestore.collection("users").document(uid).get().await()
            snapshot.getString("selectedAddressId")
        } catch (e: Exception) {
            null
        }
    }

    suspend fun updateSelectedAddressId(addressId: String?) {
        val uid = getUserId() ?: return
        val data = if (addressId != null) {
            mapOf("selectedAddressId" to addressId)
        } else {
            mapOf("selectedAddressId" to FieldValue.delete())
        }
        try {
            firestore.collection("users").document(uid).update(data).await()
        } catch (e: Exception) {
            if (addressId != null) {
                firestore.collection("users").document(uid).set(data, SetOptions.merge()).await()
            }
        }
    }

    suspend fun updateUserDetails(name: String, phone: String) {
        val uid = getUserId() ?: return
        val data = mapOf(
            "name" to name,
            "phone" to phone
        )
        // 1. Update user profile document
        firestore.collection("users").document(uid).set(data, SetOptions.merge()).await()

        // 2. Update all saved addresses for this user with new name and phone
        try {
            val addressesSnapshot = firestore.collection("users")
                .document(uid)
                .collection("savedAddresses")
                .get()
                .await()

            for (doc in addressesSnapshot.documents) {
                doc.reference.update(
                    mapOf(
                        "userName" to name,
                        "mobile" to phone
                    )
                ).await()
            }
        } catch (e: Exception) {
            e.printStackTrace()
        }
    }

    suspend fun saveAddress(addressData: Map<String, Any>): String? {
        val uid = getUserId() ?: return null
        val docRef = firestore.collection("users")
            .document(uid)
            .collection("savedAddresses")
            .add(addressData + mapOf(
                "createdAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp()
            )).await()
        return docRef.id
    }

    suspend fun updateAddress(addressId: String, addressData: Map<String, Any>) {
        val uid = getUserId() ?: return
        firestore.collection("users")
            .document(uid)
            .collection("savedAddresses")
            .document(addressId)
            .update(addressData + mapOf(
                "updatedAt" to FieldValue.serverTimestamp()
            )).await()
    }

    suspend fun deleteAddress(addressId: String) {
        val uid = getUserId() ?: return
        val userDocRef = firestore.collection("users").document(uid)
        
        // Check if deleted address was selected
        val snapshot = userDocRef.get().await()
        val currentSelectedId = snapshot.getString("selectedAddressId")

        userDocRef.collection("savedAddresses")
            .document(addressId)
            .delete()
            .await()

        if (currentSelectedId == addressId) {
            // Find next available address
            val remainingAddresses = userDocRef.collection("savedAddresses")
                .limit(1)
                .get()
                .await()
            
            val nextAddressId = remainingAddresses.documents.firstOrNull()?.id
            if (nextAddressId != null) {
                userDocRef.update("selectedAddressId", nextAddressId).await()
            } else {
                userDocRef.update("selectedAddressId", FieldValue.delete()).await()
            }
        }
    }

    suspend fun saveOrder(order: OrderModel) {
        throw UnsupportedOperationException(
            "Direct client order writes are disabled. Submit an order request instead."
        )
    }

    suspend fun submitOrderRequest(
        requestId: String,
        items: List<Map<String, Any>>,
        shippingAddress: Map<String, Any>,
        recipient: Map<String, Any>,
        paymentMethod: String,
        couponCode: String? = null,
        acceptedTotalMinor: Long? = null,
    ): String {
        val uid = getUserId() ?: throw IllegalStateException("User is not authenticated")
        require(Regex("[A-Za-z0-9_-]{1,128}").matches(requestId))
        require(couponCode == null || acceptedTotalMinor != null)
        val request = mapOf<String, Any>(
            "schemaVersion" to if (acceptedTotalMinor == null) 1 else 2,
            "status" to "PENDING",
            "items" to items,
            "itemCount" to items.sumOf { (it["quantity"] as? Int ?: 1) },
            "shippingAddress" to shippingAddress,
            "recipient" to recipient,
            "payment" to mapOf("method" to paymentMethod),
            "createdAt" to FieldValue.serverTimestamp(),
        ) + (if (acceptedTotalMinor != null) mapOf("acceptedTotalMinor" to acceptedTotalMinor)
            else emptyMap()) + (if (couponCode != null) mapOf("couponCode" to couponCode)
            else emptyMap())
        val requestRef = firestore.collection("users")
            .document(uid)
            .collection("orderRequests")
            .document(requestId)
        if (!requestRef.get(Source.SERVER).await().exists()) requestRef.set(request).await()
        val result = functions
            .getHttpsCallable("createOrder")
            .call(mapOf("requestId" to requestId))
            .await()
        return ((result.data as? Map<*, *>)?.get("orderId") as? String)
            ?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("Order service did not confirm an order ID")
    }

    /** Read only authoritative order fields; never include shipping or recipient data in analytics. */
    suspend fun getConfirmedCodOrderAnalytics(orderId: String): Pair<Long, List<AnalyticsItem>> {
        val uid = getUserId() ?: throw IllegalStateException("Signed out")
        val orderRef = firestore.collection("orders").document(orderId)
        val order = orderRef.get(Source.SERVER).await()
        require(order.getString("userId") == uid && order.getString("status") == "CONFIRMED" &&
            order.getString("currency") == "INR" &&
            (order.get("payment") as? Map<*, *>)?.get("method") == "COD") {
            "Order is not a confirmed COD order"
        }
        val totalMinor = order.getLong("totalMinor") ?: error("Order total missing")
        require(totalMinor >= 0) { "Invalid order total" }
        val items = orderRef.collection("items").get(Source.SERVER).await().documents.map { item ->
            AnalyticsItem(
                id = item.getString("productId") ?: error("Product ID missing"),
                variantId = item.getString("variantId"),
                price = (item.getLong("unitPriceMinor") ?: error("Price missing")) / 100.0,
                quantity = (item.getLong("quantity") ?: error("Quantity missing")).toInt(),
            )
        }
        require(items.isNotEmpty()) { "Order items missing" }
        return totalMinor to items
    }

    fun observeOrders(): Flow<List<OrderModel>> = combine(
        observeCurrentOrders(), observeLegacyOrders()
    ) { current, legacy ->
        (current + legacy).sortedByDescending { it.orderDate.toDate().time }
    }

    private fun observeCurrentOrders(): Flow<List<OrderModel>> = callbackFlow {
        val uid = getUserId()
        if (uid == null) {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val listener = firestore.collection("orders")
            .whereEqualTo("userId", uid)
            .orderBy("placedAt", Query.Direction.DESCENDING)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    close(error)
                    return@addSnapshotListener
                }
                trySend(snapshot?.documents?.map { it.toCurrentOrder() } ?: emptyList())
            }
        awaitClose { listener.remove() }
    }

    private fun DocumentSnapshot.toCurrentOrder(): OrderModel {
        val preview = get("preview") as? Map<*, *>
        val payment = get("payment") as? Map<*, *>
        val shippingAddress = get("shippingAddress") as? Map<*, *>
        val recipient = get("recipient") as? Map<*, *>
        val itemCount = (getLong("itemCount") ?: 1L).toInt().coerceAtLeast(1)
        return OrderModel(
            id = id,
            title = preview?.get("title") as? String ?: "Order",
            description = if (itemCount > 1) "$itemCount items" else "",
            imageUrl = preview?.get("imageUrl") as? String,
            price = (getLong("totalMinor") ?: 0L).toDouble() / 100 / itemCount,
            quantity = itemCount,
            status = getString("status") ?: "CONFIRMED",
            orderDate = getTimestamp("placedAt") ?: com.google.firebase.Timestamp.now(),
            expectedDeliveryDate = getTimestamp("expectedDeliveryAt"),
            listingPrice = ((getLong("subtotalMinor") ?: 0L) + (getLong("discountMinor") ?: 0L)).toDouble() / 100,
            paymentMethod = payment?.get("method") as? String ?: "",
            deliveryAddress = listOfNotNull(
                (shippingAddress?.get("flatNo") as? String)?.takeIf { it.isNotBlank() },
                (shippingAddress?.get("address") as? String)?.takeIf { it.isNotBlank() },
            ).joinToString(", "),
            recipientName = recipient?.get("name") as? String ?: "",
            recipientPhone = recipient?.get("phone") as? String ?: "",
        )
    }

    private fun observeLegacyOrders(): Flow<List<OrderModel>> = callbackFlow {
        val uid = getUserId()
        if (uid == null) {
            trySend(emptyList())
            close()
            return@callbackFlow
        }
        val listener = firestore.collection("users")
            .document(uid)
            .collection("orders")
            .orderBy("orderDate", Query.Direction.DESCENDING)
            .addSnapshotListener { snapshot, error ->
                if (error != null) {
                    close(error)
                    return@addSnapshotListener
                }
                val orders = snapshot?.documents?.mapNotNull { doc ->
                    doc.toObject(OrderModel::class.java)?.copy(id = doc.id)
                } ?: emptyList()
                trySend(orders)
            }
        awaitClose { listener.remove() }
    }
}

data class AddressEntity(
    val id: String,
    val userName: String,
    val flatNo: String,
    val address: String,
    val mobile: String,
    val latitude: Double,
    val longitude: Double,
    val placeName: String,
    val addressType: String
) {
    val displayAddress: String
        get() = if (flatNo.isNotBlank()) "$flatNo, $address" else address
}
