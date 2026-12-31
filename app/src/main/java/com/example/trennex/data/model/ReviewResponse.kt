package com.example.trennex.data.model

data class ReviewResponse(
    val rating : Int,
    val comment: String,
    val date: String,
    val reviewerName: String,
    val verifiedPurchase: Boolean = false,
    val id: String = "",
)
