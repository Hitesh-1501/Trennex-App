package com.example.trennex.repository.product

import com.example.trennex.data.model.ReviewResponse
import com.google.firebase.Timestamp

/** Bounded product-review snapshots are data, never purchase evidence. */
internal object PublicReviewMapper {
    fun appendDistinct(current: List<ReviewResponse>, next: List<ReviewResponse>): List<ReviewResponse> {
        val seen = current.map { it.id }.toMutableSet()
        return current + next.filter { it.id.isNotBlank() && seen.add(it.id) }
    }
    fun review(id: String, data: Map<String, Any>): ReviewResponse? {
        if (data["status"] != "PUBLISHED") return null
        val rating = (data["rating"] as? Number)?.toInt() ?: return null
        if (rating !in 1..5 || (data["rating"] as Number).toDouble() != rating.toDouble()) return null
        val comment = (data["comment"] ?: data["text"]) as? String ?: return null
        if (comment.isBlank() || comment.length > 2000) return null
        val verified = Regex("vr_[a-f0-9]{40}").matches(id) && data["verifiedPurchase"] == true
        val name = if (verified) "Verified Customer · Verified purchase"
            else (data["reviewerName"] as? String)?.take(80)?.ifBlank { "Customer" } ?: "Customer"
        val date = (data["createdAt"] as? Timestamp)?.toDate()?.toString()
            ?: (data["date"] as? String).orEmpty()
        return ReviewResponse(rating, comment, date, name, verified, id)
    }

    fun verifiedRating(data: Any?): Pair<Double, Int> {
        val value = data as? Map<*, *> ?: return 0.0 to 0
        if (value["schemaVersion"] != 1L && value["schemaVersion"] != 1) return 0.0 to 0
        val countNumber = (value["count"] as? Number)?.toDouble() ?: return 0.0 to 0
        val sumNumber = (value["sum"] as? Number)?.toDouble() ?: return 0.0 to 0
        val average = (value["average"] as? Number)?.toDouble() ?: return 0.0 to 0
        if (!countNumber.isFinite() || !sumNumber.isFinite() || !average.isFinite()
            || countNumber < 0 || countNumber > Int.MAX_VALUE / 5
            || sumNumber < 0 || sumNumber > countNumber * 5
            || countNumber != countNumber.toLong().toDouble()
            || sumNumber != sumNumber.toLong().toDouble()) return 0.0 to 0
        val count = countNumber.toInt()
        val sum = sumNumber.toLong()
        if (sum < count || sum > count * 5L
            || average != if (count > 0) sum.toDouble() / count else 0.0) return 0.0 to 0
        return average to count
    }
}
