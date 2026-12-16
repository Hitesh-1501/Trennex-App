package com.example.trennex.ui.home.model

data class BannerModel (
    val id : Int,
    val banner : String,
    val destinationType: String = "DISPLAY_ONLY",
    val destinationId: String? = null,
    val altText: String? = null,
)
