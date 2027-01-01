package com.example.trennex.viewmodel.cart

import androidx.lifecycle.ViewModel
import com.example.trennex.BuildConfig
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import com.example.trennex.repository.user.AddressEntity
import com.example.trennex.repository.user.UserRepository
import com.example.trennex.data.local.AccountScope
import com.example.trennex.ui.cart.CartUiState
import com.example.trennex.analytics.AppAnalytics
import com.example.trennex.crash.AppCrash
import com.example.trennex.crash.CrashArea
import com.example.trennex.analytics.AnalyticsEvents
import com.example.trennex.utils.cart.CartStore
import com.example.trennex.repository.marketing.MarketingRepository
import com.example.trennex.data.model.marketing.CheckoutQuote
import com.example.trennex.data.model.marketing.CouponPreview
import com.google.firebase.functions.FirebaseFunctionsException
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.Instant
import java.util.UUID

data class CheckoutState(
    val isSubmitting: Boolean = false,
    val isSuccess: Boolean = false,
    val errorMessage: String? = null,
)

data class CheckoutPricingState(
    val quote: CheckoutQuote? = null,
    val couponCode: String? = null,
    val couponPreview: CouponPreview? = null,
    val isLoading: Boolean = false,
    val message: String? = null,
    val couponNeedsRevalidation: Boolean = false,
) {
    val totalMinor: Long? get() = if (couponCode != null) couponPreview?.totalMinor
        else quote?.totalMinor
    val validUntil: Instant? get() = if (couponCode != null) couponPreview?.validUntil
        else quote?.validUntil
    fun invalidatedByCartChange(): CheckoutPricingState = CheckoutPricingState(
        couponNeedsRevalidation = couponCode != null)
}

class CartViewModel(private val savedState: SavedStateHandle): ViewModel() {
    private val userRepository = UserRepository()
    private val marketingRepository = MarketingRepository()
    private val _pricing = MutableStateFlow(CheckoutPricingState())
    val pricing: StateFlow<CheckoutPricingState> = _pricing
    private var lastCartFingerprint: String? = null
    private fun cartFingerprint(): String = uiState.value.items.filter { it.isSelected }
        .joinToString("|") { "${it.cartKey}:${it.quantity}" }

    private fun selectedCatalogCart(): List<Map<String, Any>>? {
        val selected = uiState.value.items.filter { it.isSelected }
        if (selected.isEmpty() || selected.any { it.productId == null || it.variantId == null }) return null
        return selected.map { mapOf("productId" to requireNotNull(it.productId),
            "variantId" to requireNotNull(it.variantId), "quantity" to it.quantity) }
    }

    fun refreshQuote() {
        if (!BuildConfig.ENABLE_C6_MARKETING) return
        val cart = selectedCatalogCart() ?: return
        val fingerprint = cartFingerprint()
        val owner = userRepository.getUserId()
        viewModelScope.launch {
            _pricing.value = _pricing.value.copy(isLoading = true, message = null)
            try {
                val quote = marketingRepository.quote(cart)
                if (fingerprint == cartFingerprint() && owner == userRepository.getUserId()) {
                    _pricing.value = _pricing.value.copy(quote = quote, isLoading = false)
                }
            } catch (error: Exception) {
                if (fingerprint == cartFingerprint() && owner == userRepository.getUserId()) {
                    _pricing.value = CheckoutPricingState(message =
                        "We couldn't confirm your order total. Refresh the price and try again.")
                }
            }
        }
    }

    fun applyCoupon(rawCode: String) {
        if (!BuildConfig.ENABLE_C6_MARKETING) return
        val code = rawCode.trim().uppercase()
        val cart = selectedCatalogCart() ?: run {
            _pricing.value = _pricing.value.copy(message = "Coupons are available for eligible products only.")
            return
        }
        if (!Regex("[A-Z0-9-]{8,64}").matches(code)) {
            _pricing.value = _pricing.value.copy(message = "Enter a valid coupon code.")
            return
        }
        val fingerprint = cartFingerprint()
        val owner = userRepository.getUserId()
        viewModelScope.launch {
            _pricing.value = _pricing.value.copy(isLoading = true, message = null,
                couponNeedsRevalidation = false)
            try {
                val preview = marketingRepository.validateCoupon(code, cart)
                if (fingerprint != cartFingerprint() || owner != userRepository.getUserId()) return@launch
                _pricing.value = if (preview.eligible && preview.validUntil?.isAfter(Instant.now()) == true)
                    _pricing.value.copy(couponCode = code, couponPreview = preview,
                        isLoading = false, couponNeedsRevalidation = false, message = null)
                else _pricing.value.copy(couponCode = null, couponPreview = null,
                    isLoading = false, message = if (preview.eligible &&
                        preview.validUntil?.isBefore(Instant.now()) == true)
                        "This coupon has expired." else "This coupon is not available for your cart.")
            } catch (error: Exception) {
                if (fingerprint != cartFingerprint() || owner != userRepository.getUserId()) return@launch
                _pricing.value = _pricing.value.copy(couponCode = null, couponPreview = null,
                    isLoading = false, message = "Coupon check failed. Please retry later.")
            }
        }
    }

    fun removeCoupon() {
        _pricing.value = _pricing.value.copy(couponCode = null, couponPreview = null,
            couponNeedsRevalidation = false, message = null)
    }
    private val _checkoutState = MutableStateFlow(CheckoutState())
    val checkoutState: StateFlow<CheckoutState> = _checkoutState

    val uiState: StateFlow<CartUiState> = combine(
        CartStore.items,
        userRepository.observeSavedAddresses().catch {
            android.util.Log.w("CartViewModel", "Address listener stopped", it)
            emit(emptyList())
        },
        userRepository.observeSelectedAddressId().catch {
            android.util.Log.w("CartViewModel", "Selected-address listener stopped", it)
            emit(null)
        },
        flow { emit(userRepository.getUserDetails()) }
    ) { items, addresses, selectedId, userDetails ->
        val selected = addresses.find { it.id == selectedId }
        CartUiState.from(
            items = items,
            selectedAddress = selected,
            savedAddresses = addresses,
            userName = userDetails?.get("name").orEmpty().ifBlank { "Guest User" },
            userPhone = userDetails?.get("phone").orEmpty()
        )
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5000),
        initialValue = CartUiState()
    )

    init {
        viewModelScope.launch {
            uiState.collect { state ->
                val fingerprint = state.items.filter { it.isSelected }
                    .joinToString("|") { "${it.cartKey}:${it.quantity}" }
                if (lastCartFingerprint != null && lastCartFingerprint != fingerprint) {
                    _pricing.value = _pricing.value.invalidatedByCartChange()
                }
                lastCartFingerprint = fingerprint
            }
        }
    }

    fun toggleAll(selected: Boolean) = CartStore.toggleSelectAll(selected)
    fun toggleItem(cartKey: String, selected: Boolean) = CartStore.toggleSelection(cartKey, selected)
    fun updateQuantity(cartKey: String, quantity: Int) = CartStore.updateQuantity(cartKey, quantity)
    fun removeItem(cartKey: String) = CartStore.removeItem(cartKey)

    fun deleteSelectedItems() = CartStore.deleteSelectedItems()

    fun resetCheckoutState() {
        if (!_checkoutState.value.isSubmitting) _checkoutState.value = CheckoutState()
    }

    fun placeOrder(isOnline: Boolean) {
        if (_checkoutState.value.isSubmitting || _checkoutState.value.isSuccess) return
        if (!isOnline) {
            _checkoutState.value = CheckoutState(errorMessage = "Connect to the internet before placing your order.")
            return
        }
        val selectedItems = uiState.value.items.filter { it.isSelected }
        android.util.Log.d("CartViewModel", "placeOrder: items count = ${selectedItems.size}")
        if (selectedItems.isEmpty()) {
            _checkoutState.value = CheckoutState(errorMessage = "Your cart has no selected items.")
            return
        }

        val checkoutOwner = AccountScope.currentOwner()
        _checkoutState.value = CheckoutState(isSubmitting = true)
        AppCrash.get().log(CrashArea.CHECKOUT, "start")
        viewModelScope.launch {
            try {
                val address = uiState.value.selectedAddress
                    ?: throw IllegalStateException("Please select a delivery address")
                val catalogCart = selectedCatalogCart()
                val code = _pricing.value.couponCode
                val fingerprint = buildString {
                    append(checkoutOwner)
                    append('|')
                    append(lastCartFingerprint)
                    append('|')
                    append(address.id)
                    append('|')
                    append(code ?: "")
                }
                val pendingId = savedState.get<String>("pendingCheckoutId")
                if (pendingId != null && savedState.get<String>("pendingCheckoutFingerprint") != fingerprint) {
                    throw IllegalStateException("A prior checkout needs reconciliation before changing the cart.")
                }
                var acceptedTotalMinor: Long? = savedState.get("pendingAcceptedTotal")
                if (pendingId == null && catalogCart != null && BuildConfig.ENABLE_C6_MARKETING) {
                    val previous = _pricing.value
                    val previousTotal = previous.totalMinor
                    if (previousTotal == null || previous.validUntil?.isAfter(Instant.now()) != true) {
                        refreshQuote()
                        throw IllegalStateException("Review the current checkout price before placing your order.")
                    }
                    val latest = marketingRepository.quote(catalogCart)
                    val currentTotal = if (code == null) latest.totalMinor else {
                        val coupon = marketingRepository.validateCoupon(code, catalogCart)
                        if (!coupon.eligible || coupon.validUntil?.isAfter(Instant.now()) != true) {
                            _pricing.value = previous.copy(couponCode = null, couponPreview = null,
                                quote = latest, message = "Coupon expired or is no longer eligible.")
                            throw IllegalStateException("Coupon expired. Review pricing before ordering.")
                        }
                        _pricing.value = previous.copy(quote = latest, couponPreview = coupon)
                        coupon.totalMinor ?: throw IllegalStateException("We couldn't confirm your coupon savings. Please try again.")
                    }
                    if (currentTotal > previousTotal) {
                        _pricing.value = _pricing.value.copy(quote = latest,
                            message = "Price changed. Review the new total and tap Place order again.")
                        throw IllegalStateException("Price changed. Please review the new total.")
                    }
                    acceptedTotalMinor = previousTotal
                }
                val requestId = pendingId ?: UUID.randomUUID().toString().also {
                    savedState["pendingCheckoutId"] = it
                    savedState["pendingCheckoutFingerprint"] = fingerprint
                    acceptedTotalMinor?.let { total -> savedState["pendingAcceptedTotal"] = total }
                }
                val orderId = userRepository.submitOrderRequest(
                    requestId = requestId,
                    items = selectedItems.map { item ->
                        buildMap<String, Any> {
                            if (item.productId != null && item.variantId != null) {
                                put("productId", item.productId)
                                put("variantId", item.variantId)
                            } else put("legacyId", item.id)
                            put("quantity", item.quantity.coerceIn(1, 10))
                        }
                    },
                    shippingAddress = mapOf(
                        "address" to address.address,
                        "flatNo" to address.flatNo,
                        "placeName" to address.placeName,
                        "addressType" to address.addressType,
                        "latitude" to address.latitude,
                        "longitude" to address.longitude,
                    ),
                    recipient = mapOf(
                        "name" to uiState.value.userName,
                        "phone" to uiState.value.userPhone,
                    ),
                    paymentMethod = "COD",
                    couponCode = code,
                    acceptedTotalMinor = acceptedTotalMinor,
                )
                savedState.remove<String>("pendingCheckoutId")
                savedState.remove<String>("pendingCheckoutFingerprint")
                savedState.remove<Long>("pendingAcceptedTotal")
                android.util.Log.d("CartViewModel", "order confirmed")
                CartStore.deleteSelectedItems(checkoutOwner)
                _checkoutState.value = CheckoutState(isSuccess = true)
                AppCrash.get().log(CrashArea.CHECKOUT, "complete")
                // Analytics is intentionally outside the checkout success path.
                if (AppAnalytics.get().isCollectionEnabled) {
                    try {
                        val (totalMinor, items) = userRepository.getConfirmedCodOrderAnalytics(orderId)
                        AppAnalytics.get().trackPurchaseOnce(orderId,
                            AnalyticsEvents.confirmedCodOrder(orderId, totalMinor, items))
                    } catch (analyticsError: Exception) {
                        android.util.Log.w("CartViewModel", "Confirmed order analytics unavailable", analyticsError)
                    }
                }
            } catch (e: Exception) {
                AppCrash.get().log(CrashArea.CHECKOUT, "failed")
                if (e !is IllegalStateException) AppCrash.get().recordUnexpected(CrashArea.CHECKOUT, e)
                android.util.Log.e("CartViewModel", "order request failed; cart was preserved", e)
                _checkoutState.value = CheckoutState(
                    errorMessage = (if (e is FirebaseFunctionsException &&
                        e.code == FirebaseFunctionsException.Code.NOT_FOUND
                    ) {
                        "Order service is unavailable. Please try again later."
                    } else e.message)?.takeIf { it.isNotBlank() }
                        ?: "We could not place your order. Please try again.",
                )
            }
        }
    }

    fun updateUserDetails(name: String, phone: String) {
        viewModelScope.launch {
            try {
                userRepository.updateUserDetails(name, phone)
                // The `uiState` will automatically update since it observes `getUserDetails()`
                // However, `getUserDetails` is fetched once per combine block creation in current logic.
                // We should ensure it triggers a refresh if needed, or rely on caller to manage local UI update.
            } catch (e: Exception) {
                android.util.Log.e("CartViewModel", "Failed to update user details", e)
            }
        }
    }

    fun selectAddress(address: AddressEntity) {
        viewModelScope.launch {
            userRepository.updateSelectedAddressId(address.id)
        }
    }

    fun deleteAddress(address: AddressEntity) {
        viewModelScope.launch {
            userRepository.deleteAddress(address.id)
        }
    }

    fun saveCurrentAddress(address: String, latitude: Double, longitude: Double) {
        viewModelScope.launch {
            val data = mapOf(
                "address" to address,
                "userName" to uiState.value.userName,
                "mobile" to uiState.value.userPhone,
                "addressType" to "Home",
                "latitude" to latitude,
                "longitude" to longitude,
                "placeName" to (address.take(20) + if(address.length > 20) "..." else "")
            )
            val id = userRepository.saveAddress(data)
            if (id != null) {
                userRepository.updateSelectedAddressId(id)
            }
        }
    }
}
