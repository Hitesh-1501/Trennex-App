package com.example.trennex.viewmodel.product

import androidx.lifecycle.ViewModel
import com.example.trennex.BuildConfig
import androidx.lifecycle.viewModelScope
import com.example.trennex.data.model.ProductResponse
import com.example.trennex.crash.AppCrash
import com.example.trennex.crash.CrashArea
import com.example.trennex.repository.product.ProductRepository
import com.example.trennex.repository.marketing.MarketingRepository
import com.example.trennex.data.model.marketing.CheckoutQuote
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.TimeoutCancellationException

class ProductDetailViewModel : ViewModel(){
    private val repository = ProductRepository()
    suspend fun loadPublicReviewPage(productId: String, cursor: String?) =
        repository.loadPublicReviewPage(productId, cursor)
    private val marketingRepository = MarketingRepository()
    private val _priceQuote = MutableStateFlow<CheckoutQuote?>(null)
    val priceQuote: StateFlow<CheckoutQuote?> = _priceQuote.asStateFlow()
    private var priceJob: Job? = null

    fun fetchPriceQuote(productId: String, variantId: String) {
        if (!BuildConfig.ENABLE_C6_MARKETING) return
        priceJob?.cancel()
        _priceQuote.value = null
        priceJob = viewModelScope.launch {
            try {
                val quote = marketingRepository.publicProductQuote(productId, variantId)
                val expiry = listOfNotNull(quote.validUntil,
                    quote.lines.singleOrNull()?.campaignEndAt).minOrNull() ?: quote.validUntil
                if (expiry.isAfter(java.time.Instant.now())) {
                    _priceQuote.value = quote
                    delay((expiry.toEpochMilli() - System.currentTimeMillis()).coerceAtLeast(0))
                    _priceQuote.value = null
                }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                // Catalog price remains visible; checkout requires its own fresh trusted quote.
            }
        }
    }
    private val _products = MutableStateFlow<ProductResponse?>(null)
    val products : StateFlow<ProductResponse?> = _products.asStateFlow()
    private val _isLoading = MutableStateFlow(false)
    val isLoading: StateFlow<Boolean> = _isLoading.asStateFlow()
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()
    private var fetchJob: Job? = null

    fun fetchProductDetail(id: Int){
        fetchJob?.cancel()
        _isLoading.value = true
        _error.value = null
        fetchJob = viewModelScope.launch {
            try {
                val data = withTimeout(15_000) { repository.getProductDetail(id) }
                _products.value = data
            }catch (e: Exception){
                if (e is CancellationException && e !is TimeoutCancellationException) throw e
                AppCrash.get().recordUnexpected(CrashArea.PRODUCT, e)
                _error.value = e.localizedMessage ?: "Could not load product"
            } finally {
                _isLoading.value = false
            }
        }
    }
}
