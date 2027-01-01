package com.example.trennex.ui.checkout

import android.os.Bundle
import android.transition.AutoTransition
import android.transition.TransitionManager
import android.view.View
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.isVisible
import androidx.fragment.app.Fragment
import com.example.trennex.BuildConfig
import androidx.fragment.app.activityViewModels
import androidx.fragment.app.viewModels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.fragment.findNavController
import com.example.trennex.R
import com.example.trennex.analytics.AppAnalytics
import com.example.trennex.analytics.AnalyticsEvent
import com.example.trennex.analytics.AnalyticsNames
import com.example.trennex.analytics.AnalyticsParams
import com.example.trennex.databinding.FragmentPaymentBinding
import com.example.trennex.ui.cart.CartUiState
import com.example.trennex.ui.main.MainActivity
import com.example.trennex.ui.main.ToolBarType
import com.example.trennex.ui.common.NetworkStatus
import com.example.trennex.utils.CurrencyFormator
import com.example.trennex.viewmodel.cart.CartViewModel
import com.example.trennex.viewmodel.cart.CheckoutPricingState
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay

class PaymentFragment : Fragment(R.layout.fragment_payment) {

    private var _binding: FragmentPaymentBinding? = null
    private val binding get() = _binding!!

    private val viewModel: CartViewModel by activityViewModels()
    private var requestedQuoteFor: String? = null
    private var pricingExpiryJob: Job? = null

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        _binding = FragmentPaymentBinding.bind(view)

        (activity as? MainActivity)?.showToolBar(ToolBarType.CHECKOUT, "Payment")
        (activity as? MainActivity)?.toggleCartProgress(true)
        (activity as? MainActivity)?.updateCartStep(3)

        viewModel.resetCheckoutState()
        setupListeners()
        observeViewModel()
    }

    private fun setupListeners() {
        binding.cardTotalAmount.setOnClickListener {
            toggleAmountDetailsCard()
        }
        binding.btnApplyCoupon.setOnClickListener {
            viewModel.applyCoupon(binding.inputCoupon.text?.toString().orEmpty())
        }
        binding.btnRefreshPrice.setOnClickListener { viewModel.refreshQuote() }
        binding.btnRemoveCoupon.setOnClickListener {
            viewModel.removeCoupon()
            binding.inputCoupon.text?.clear()
        }

        binding.root.findViewById<View>(R.id.optionCod).setOnClickListener { }
        configureUnavailableMethod(R.id.optionUpi, R.drawable.ic_payment_upi,
            R.string.payment_upi, R.string.payment_upi_description)
        configureUnavailableMethod(R.id.optionCard, R.drawable.ic_payment_card,
            R.string.payment_card, R.string.payment_card_description)
        configureUnavailableMethod(R.id.optionNetBanking, R.drawable.ic_payment_bank,
            R.string.payment_bank, R.string.payment_bank_description)
        binding.btnPlaceOrderCod.setOnClickListener {
            if (!NetworkStatus.isOnline(requireContext())) {
                Toast.makeText(requireContext(), R.string.payment_connect_first, Toast.LENGTH_LONG).show()
                return@setOnClickListener
            }
            if (!viewModel.checkoutState.value.isSubmitting && !viewModel.checkoutState.value.isSuccess &&
                viewModel.uiState.value.selectedAddress != null &&
                viewModel.uiState.value.selectedItems > 0)
                AppAnalytics.get().track(AnalyticsEvent(AnalyticsNames.ADD_PAYMENT_INFO,
                    mapOf(AnalyticsParams.PAYMENT_TYPE to "COD", AnalyticsParams.CURRENCY to "INR")))
            viewModel.placeOrder(isOnline = true)
        }
    }

    private fun configureUnavailableMethod(rowId: Int, iconId: Int, titleId: Int, descriptionId: Int) {
        val row = binding.root.findViewById<View>(rowId)
        row.findViewById<ImageView>(R.id.paymentMethodIcon).setImageResource(iconId)
        row.findViewById<TextView>(R.id.paymentMethodTitle).setText(titleId)
        row.findViewById<TextView>(R.id.paymentMethodDescription).setText(descriptionId)
        row.contentDescription = getString(R.string.payment_unavailable_a11y, getString(titleId))
        row.setOnClickListener {
            MaterialAlertDialogBuilder(requireContext())
                .setTitle(R.string.coming_soon_title)
                .setMessage(R.string.coming_soon_message)
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }
    }

    private fun toggleAmountDetailsCard() {
        val isExpanded = binding.layoutAmountDetails.isVisible

        TransitionManager.beginDelayedTransition(
            binding.cardTotalAmount,
            AutoTransition().apply {
                duration = 250
            }
        )

        if (isExpanded) {
            binding.layoutAmountDetails.visibility = View.GONE
            binding.ivChevron.setImageResource(R.drawable.ic_chevron_down)
        } else {
            binding.layoutAmountDetails.visibility = View.VISIBLE
            binding.ivChevron.setImageResource(R.drawable.ic_chevron_up)
        }
    }

    private fun observeViewModel() {
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                combine(viewModel.uiState, viewModel.pricing) { cart, pricing -> cart to pricing }
                    .collect { (state, pricing) ->
                    val selected = state.items.filter { it.isSelected }
                    val fingerprint = selected.joinToString("|") { "${it.cartKey}:${it.quantity}" }
                    if (BuildConfig.ENABLE_C6_MARKETING && selected.isNotEmpty() && selected.all {
                            it.productId != null && it.variantId != null } &&
                        requestedQuoteFor != fingerprint) {
                        requestedQuoteFor = fingerprint
                        viewModel.refreshQuote()
                    }
                    render(state, pricing)
                    pricingExpiryJob?.cancel()
                    val expiry = listOfNotNull(pricing.quote?.validUntil,
                        pricing.couponPreview?.validUntil).minOrNull()
                    if (expiry != null && expiry.isAfter(java.time.Instant.now())) {
                        pricingExpiryJob = viewLifecycleOwner.lifecycleScope.launch {
                            delay((expiry.toEpochMilli() - System.currentTimeMillis()).coerceAtLeast(0))
                            if (_binding != null) render(viewModel.uiState.value, viewModel.pricing.value)
                        }
                    }
                }
            }
        }
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.checkoutState.collect { state ->
                    val selected = viewModel.uiState.value.items.filter { it.isSelected }
                    val catalog = selected.isNotEmpty() && selected.all {
                        it.productId != null && it.variantId != null }
                    val preview = viewModel.pricing.value
                    binding.btnPlaceOrderCod.isEnabled =
                        !state.isSubmitting && (!catalog || (preview.totalMinor != null &&
                            preview.validUntil?.isAfter(java.time.Instant.now()) == true))
                    binding.orderProgress.isVisible = state.isSubmitting
                    binding.btnPlaceOrderCod.text = if (state.isSubmitting)
                        getString(R.string.payment_placing_order)
                    else getString(R.string.payment_place_order_amount,
                        CurrencyFormator.formatInr(viewModel.pricing.value.totalMinor?.div(100.0)
                            ?: viewModel.uiState.value.totalPrice))
                    if (state.isSuccess && findNavController().currentDestination?.id == R.id.paymentFragment) {
                        findNavController().navigate(R.id.action_paymentFragment_to_paymentSuccessFragment)
                    } else if (state.errorMessage != null) {
                        Toast.makeText(requireContext(), state.errorMessage, Toast.LENGTH_LONG).show()
                        viewModel.resetCheckoutState()
                    }
                }
            }
        }
    }

    private fun render(state: CartUiState, pricing: CheckoutPricingState) {
        val catalogCart = BuildConfig.ENABLE_C6_MARKETING && state.items.filter { it.isSelected }.let { selected ->
            selected.isNotEmpty() && selected.all { it.productId != null && it.variantId != null }
        }
        val quote = pricing.quote
        val valid = !pricing.isLoading && quote != null && quote.validUntil.isAfter(java.time.Instant.now()) &&
            (pricing.couponCode == null || pricing.couponPreview?.validUntil
                ?.isAfter(java.time.Instant.now()) == true)
        val total = if (catalogCart && valid) pricing.totalMinor?.div(100.0) ?: state.totalPrice
            else state.totalPrice
        val catalogSavings = quote?.catalogMrpSavingsMinor?.div(100.0) ?: state.totalDiscount
        val promotion = if (pricing.couponCode == null) quote?.promotionDiscountMinor ?: 0L
            else 0L
        val coupon = pricing.couponPreview?.discountMinor ?: 0L
        val confirmedQuote = quote?.takeIf { catalogCart && valid }
        binding.tvMrp.text = CurrencyFormator.formatInr(
            confirmedQuote?.let { (it.baseSubtotalMinor + it.catalogMrpSavingsMinor) / 100.0 }
                ?: state.totalMrp)
        binding.tvPlatformFee.text = getString(R.string.payment_zero_fee)
        binding.tvDiscount.text = getString(R.string.payment_savings_amount,
            CurrencyFormator.formatInr(catalogSavings + (promotion + coupon) / 100.0))
        binding.tvTotalAmount.text = CurrencyFormator.formatInr(total)
        binding.tvPriceBreakdown.text = confirmedQuote?.let {
            getString(R.string.payment_price_breakdown,
                CurrencyFormator.formatInr(it.baseSubtotalMinor / 100.0),
                CurrencyFormator.formatInr(catalogSavings),
                CurrencyFormator.formatInr(promotion / 100.0),
                CurrencyFormator.formatInr(coupon / 100.0))
        } ?: ""
        binding.tvPricingStatus.text = when {
            pricing.isLoading -> getString(R.string.payment_checking_price)
            catalogCart && !valid -> getString(R.string.payment_price_unavailable)
            catalogCart -> getString(R.string.payment_price_confirmed)
            else -> getString(R.string.payment_price_at_order)
        }
        binding.couponCard.isVisible = BuildConfig.ENABLE_C6_MARKETING && catalogCart
        binding.couponInputRow.isVisible = pricing.couponCode == null
        binding.appliedCouponRow.isVisible = pricing.couponCode != null
        binding.tvAppliedCoupon.text = when {
            pricing.couponCode == null -> ""
            pricing.couponPreview?.validUntil?.isAfter(java.time.Instant.now()) != true ->
                getString(R.string.payment_coupon_expired)
            else -> getString(R.string.payment_coupon_applied, pricing.couponCode,
                CurrencyFormator.formatInr(coupon / 100.0))
        }
        binding.couponProgress.isVisible = pricing.isLoading
        val couponFeedback = if (pricing.couponNeedsRevalidation)
            getString(R.string.payment_coupon_reapply) else pricing.message.orEmpty()
        binding.tvCouponFeedback.text = couponFeedback
        binding.tvCouponFeedback.isVisible = couponFeedback.isNotBlank()
        binding.tvCouponFeedback.setTextColor(androidx.core.content.ContextCompat.getColor(
            requireContext(), if (pricing.message != null) R.color.colorError else R.color.textSecondary))
        binding.btnRefreshPrice.isVisible = catalogCart
        binding.btnApplyCoupon.isEnabled = !pricing.isLoading && catalogCart
        binding.btnPlaceOrderCod.isEnabled =
            !viewModel.checkoutState.value.isSubmitting && (!catalogCart || valid)
        if (!viewModel.checkoutState.value.isSubmitting) binding.btnPlaceOrderCod.text =
            getString(R.string.payment_place_order_amount, CurrencyFormator.formatInr(total))
    }

    override fun onDestroyView() {
        pricingExpiryJob?.cancel()
        pricingExpiryJob = null
        super.onDestroyView()
        _binding = null
    }
}
