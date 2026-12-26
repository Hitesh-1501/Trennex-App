package com.example.trennex.ui.profile.model

data class CustomerReviewEligibility(
    val eligible: Boolean,
    val reason: String?,
    val review: CustomerReview?,
)

data class CustomerReview(
    val reviewId: String,
    val orderId: String,
    val itemId: String,
    val rating: Int,
    val title: String,
    val text: String,
    val moderationStatus: String,
    val revision: Long,
)

object CustomerReviewContract {
    private val id = Regex("[A-Za-z0-9_-]{1,128}")
    fun content(rating: Int, title: String, text: String): Pair<String, String> {
        require(rating in 1..5)
        val cleanTitle = title.replace(Regex("\\s+"), " ").trim()
        val cleanText = text.replace(Regex("\\s+"), " ").trim()
        require(cleanTitle.length <= 120 && cleanText.isNotEmpty() && cleanText.length <= 2000)
        require(!listOf(cleanTitle, cleanText).any {
            it.any { character -> character == '<' || character == '>' || character.isISOControl() }
        })
        return cleanTitle to cleanText
    }
    fun review(raw: Any?): CustomerReview {
        val data = raw as? Map<*, *> ?: error("Review unavailable")
        val reviewId = data["reviewId"] as? String ?: error("Review unavailable")
        val orderId = data["orderId"] as? String ?: error("Review unavailable")
        val itemId = data["itemId"] as? String ?: error("Review unavailable")
        require(reviewId.matches(Regex("vr_[a-f0-9]{40}")) && orderId.matches(id) && itemId.matches(id))
        val rawRating = data["rating"] as? Number ?: error("Review unavailable")
        val rawRevision = data["revision"] as? Number ?: error("Review unavailable")
        require(rawRating.toDouble() == rawRating.toInt().toDouble()
            && rawRevision.toDouble() == rawRevision.toLong().toDouble())
        val rating = rawRating.toInt()
        val revision = rawRevision.toLong()
        val title = data["title"] as? String ?: error("Review unavailable")
        val text = data["text"] as? String ?: error("Review unavailable")
        val status = data["moderationStatus"] as? String ?: error("Review unavailable")
        require(status in setOf("PENDING", "APPROVED", "REJECTED", "HIDDEN") && revision >= 1)
        content(rating, title, text)
        return CustomerReview(reviewId, orderId, itemId, rating, title, text, status, revision)
    }
    fun eligibility(raw: Any?): CustomerReviewEligibility {
        val data = raw as? Map<*, *> ?: error("Review eligibility unavailable")
        val eligible = data["eligible"] as? Boolean ?: error("Review eligibility unavailable")
        val reason = data["reason"] as? String
        require((eligible && reason == null) || (!eligible && reason in setOf("NOT_ELIGIBLE", "ALREADY_REVIEWED")))
        val review = data["review"]?.let(::review)
        require((reason == "ALREADY_REVIEWED") == (review != null))
        return CustomerReviewEligibility(eligible, reason, review)
    }
    fun committed(raw: Any?, orderId: String, itemId: String): String {
        val data = raw as? Map<*, *> ?: error("Review outcome unavailable")
        val reviewId = data["reviewId"] as? String ?: error("Review outcome unavailable")
        require(reviewId.matches(Regex("vr_[a-f0-9]{40}")) && data["orderId"] == orderId
            && data["itemId"] == itemId && data["moderationStatus"] == "PENDING"
            && (data["revision"] as? Number)?.toLong() == 1L)
        return reviewId
    }
}
