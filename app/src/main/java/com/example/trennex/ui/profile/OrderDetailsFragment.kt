package com.example.trennex.ui.profile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Bundle
import android.view.View
import android.widget.Toast
import android.widget.TextView
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RatingBar
import androidx.appcompat.app.AlertDialog
import androidx.core.widget.addTextChangedListener
import androidx.fragment.app.Fragment
import androidx.fragment.app.activityViewModels
import androidx.fragment.app.viewModels
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.fragment.findNavController
import androidx.navigation.fragment.navArgs
import com.bumptech.glide.Glide
import com.example.trennex.R
import com.example.trennex.config.OrderFeatureAvailability
import com.example.trennex.databinding.DialogOrderDeliveryAddressBinding
import com.example.trennex.databinding.DialogOrderUserDetailsBinding
import com.example.trennex.databinding.FragmentOrderDetailsBinding
import com.example.trennex.ui.main.MainActivity
import com.example.trennex.ui.main.ToolBarType
import com.example.trennex.utils.CurrencyFormator
import com.example.trennex.viewmodel.cart.CartViewModel
import com.example.trennex.viewmodel.order.OrderTrackingViewModel
import com.example.trennex.viewmodel.order.TrackingState
import com.example.trennex.viewmodel.order.CustomerReviewViewModel
import com.example.trennex.viewmodel.order.CustomerReviewsState
import com.example.trennex.ui.profile.model.OrderTrackingContract
import com.google.firebase.auth.FirebaseAuth
import java.text.DateFormat
import kotlinx.coroutines.launch

class OrderDetailsFragment : Fragment(R.layout.fragment_order_details) {

    private var _binding: FragmentOrderDetailsBinding? = null
    private val binding get() = _binding!!

    private val args: OrderDetailsFragmentArgs by navArgs()
    private val viewModel: CartViewModel by activityViewModels()
    private val trackingViewModel: OrderTrackingViewModel by viewModels()
    private val reviewViewModel: CustomerReviewViewModel by viewModels()
    private val authListener = FirebaseAuth.AuthStateListener {
        if (OrderFeatureAvailability.enabled) {
            trackingViewModel.refresh(args.orderId)
            reviewViewModel.refresh(args.orderId)
        }
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)
        _binding = FragmentOrderDetailsBinding.bind(view)

        (activity as? MainActivity)?.showToolBar(ToolBarType.TITLE, "Order Details")

        bindOrderData()
        observeUserData()
        binding.cardTracking.visibility = if (OrderFeatureAvailability.enabled) View.VISIBLE else View.GONE
        binding.layoutCustomerReviews.visibility = if (OrderFeatureAvailability.enabled) View.VISIBLE else View.GONE
        if (OrderFeatureAvailability.enabled) {
            observeTracking()
            observeResolution()
            observeReviews()
        }
        setupListeners()
    }

    override fun onStart() {
        super.onStart()
        if (OrderFeatureAvailability.enabled) FirebaseAuth.getInstance().addAuthStateListener(authListener)
    }

    override fun onStop() {
        if (OrderFeatureAvailability.enabled) FirebaseAuth.getInstance().removeAuthStateListener(authListener)
        super.onStop()
    }

    private fun observeTracking() {
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                trackingViewModel.state.collect { state ->
                    binding.layoutTrackingEvents.removeAllViews()
                    binding.btnRetryTracking.visibility = if (state == TrackingState.Error) View.VISIBLE else View.GONE
                    when (state) {
                        TrackingState.Loading -> {
                            binding.tvTrackingStatus.text = getString(R.string.tracking_loading)
                            binding.tvTrackingReference.text = ""
                        }
                        TrackingState.Error -> {
                            binding.tvTrackingStatus.text = getString(R.string.tracking_error)
                            binding.tvTrackingReference.text = ""
                        }
                        is TrackingState.Ready -> {
                            val tracking = state.tracking
                            binding.tvTrackingStatus.text = getString(R.string.tracking_current_status,
                                OrderTrackingContract.statusLabel(tracking.status))
                            binding.tvTrackingReference.text = when {
                                tracking.simulatedReference != null -> getString(R.string.tracking_simulated_reference, tracking.simulatedReference)
                                tracking.legacy -> getString(R.string.tracking_legacy)
                                else -> getString(R.string.tracking_no_shipment)
                            }
                            val resolutionLines = listOfNotNull(
                                tracking.returnState?.let { "Return: ${OrderTrackingContract.statusLabel(it)}" },
                                tracking.simulatedRefundStatus?.let { status ->
                                    getString(R.string.order_simulated_refund,
                                        status.replace('_', ' ').lowercase(),
                                        "%.2f".format((tracking.simulatedRefundEligibleMinor ?: 0L) / 100.0))
                                })
                            if (resolutionLines.isNotEmpty()) binding.tvTrackingReference.text =
                                listOf(binding.tvTrackingReference.text.toString(),
                                    *resolutionLines.toTypedArray()).joinToString("\n")
                            binding.btnCancelOrder.visibility = if (
                                "CANCEL_ORDER" in tracking.allowedResolutionActions &&
                                !tracking.legacy && !trackingViewModel.resolution.value.pending
                            ) View.VISIBLE else View.GONE
                            binding.btnRequestReturn.visibility = if (
                                "REQUEST_RETURN" in tracking.allowedResolutionActions &&
                                !tracking.legacy && !trackingViewModel.resolution.value.pending
                            ) View.VISIBLE else View.GONE
                            if (tracking.events.isEmpty()) {
                                binding.layoutTrackingEvents.addView(trackingText(getString(R.string.tracking_no_events)))
                            } else {
                                tracking.events.forEach { event ->
                                    val time = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT)
                                        .format(event.occurredAt.toDate())
                                    binding.layoutTrackingEvents.addView(trackingText(
                                        getString(R.string.tracking_event, OrderTrackingContract.statusLabel(event.type), time)
                                    ))
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private fun observeResolution() {
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                trackingViewModel.resolution.collect { state ->
                    binding.tvResolutionNotice.visibility = if (state.notice == null) View.GONE else View.VISIBLE
                    binding.tvResolutionNotice.text = state.notice
                    binding.btnCheckResolution.visibility = if (state.pending) View.VISIBLE else View.GONE
                    binding.btnCheckResolution.isEnabled = !state.busy
                    val ready = (trackingViewModel.state.value as? TrackingState.Ready)?.tracking
                    binding.btnCancelOrder.visibility = if (!state.pending && !state.busy &&
                        ready?.allowedResolutionActions?.contains("CANCEL_ORDER") == true) View.VISIBLE else View.GONE
                    binding.btnRequestReturn.visibility = if (!state.pending && !state.busy &&
                        ready?.allowedResolutionActions?.contains("REQUEST_RETURN") == true) View.VISIBLE else View.GONE
                }
            }
        }
    }

    private fun confirmResolution(action: String) {
        val choices = if (action == "CANCEL_ORDER")
            listOf("Changed my mind" to "CHANGED_MIND", "Order mistake" to "ORDER_MISTAKE",
                "Other" to "OTHER")
        else listOf("Damaged" to "DAMAGED", "Wrong item" to "WRONG_ITEM",
            "Not as described" to "NOT_AS_DESCRIBED", "Other" to "OTHER")
        var selected = -1
        val dialog = AlertDialog.Builder(requireContext())
            .setTitle(if (action == "CANCEL_ORDER") "Cancel this order?" else "Request a return?")
            .setMessage("Choose a reason and confirm. The trusted service checks eligibility again.")
            .setSingleChoiceItems(choices.map { it.first }.toTypedArray(), -1) { _, index ->
                selected = index
            }
            .setNegativeButton("Keep order", null)
            .setPositiveButton("Confirm", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (selected < 0) return@setOnClickListener
                trackingViewModel.submit(args.orderId, action, choices[selected].second)
                dialog.dismiss()
            }
        }
        dialog.show()
    }

    private fun trackingText(value: String) = TextView(requireContext()).apply {
        text = value
        textSize = 14f
        setPadding(0, 8, 0, 8)
        contentDescription = value
    }

    private fun observeReviews() {
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                reviewViewModel.state.collect { state ->
                    val area = binding.layoutCustomerReviews
                    area.removeAllViews()
                    area.addView(trackingText("Purchase reviews").apply { textSize = 18f })
                    when (state) {
                        CustomerReviewsState.Loading -> area.addView(trackingText("Loading review eligibility…"))
                        CustomerReviewsState.Unavailable -> {
                            area.addView(trackingText("Review status unavailable."))
                            area.addView(Button(requireContext()).apply {
                                text = "Retry review status"
                                setOnClickListener { reviewViewModel.refresh(args.orderId) }
                            })
                        }
                        is CustomerReviewsState.Ready -> {
                            area.addView(Button(requireContext()).apply {
                                text = "Refresh review status"
                                setOnClickListener { reviewViewModel.refresh(args.orderId) }
                            })
                            state.items.forEach { item ->
                            area.addView(trackingText(item.name))
                            item.notice?.let { area.addView(trackingText(it)) }
                            if (item.eligible && !item.pending && !item.busy) {
                                area.addView(Button(requireContext()).apply {
                                    text = "Write review"
                                    setOnClickListener { showReviewDialog(item.itemId, item.name) }
                                })
                            }
                            if (item.pending) area.addView(Button(requireContext()).apply {
                                text = "Check review status"
                                isEnabled = !item.busy
                                setOnClickListener { reviewViewModel.reconcile(item.itemId) }
                            })
                            }
                        }
                    }
                }
            }
        }
    }

    private fun showReviewDialog(itemId: String, name: String) {
        val context = requireContext()
        val form = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 16, 32, 0)
        }
        val stars = RatingBar(context).apply {
            numStars = 5; stepSize = 1f; rating = 0f
            contentDescription = "Rating from one to five stars"
        }
        val title = EditText(context).apply {
            hint = "Title (optional)"; maxLines = 1
            filters = arrayOf(android.text.InputFilter.LengthFilter(120))
        }
        val text = EditText(context).apply {
            hint = "Review text"; minLines = 3; maxLines = 6
            filters = arrayOf(android.text.InputFilter.LengthFilter(2000))
        }
        form.addView(stars); form.addView(title); form.addView(text)
        val dialog = AlertDialog.Builder(context).setTitle("Review $name")
            .setMessage("Verified purchase reviews are reviewed before publication. Images are unavailable.")
            .setView(form).setNegativeButton("Cancel", null)
            .setPositiveButton("Submit", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                try {
                    com.example.trennex.ui.profile.model.CustomerReviewContract.content(
                        stars.rating.toInt(), title.text.toString(), text.text.toString())
                    reviewViewModel.submit(itemId, stars.rating.toInt(),
                        title.text.toString(), text.text.toString())
                    dialog.dismiss()
                } catch (_: Exception) {
                    text.error = "Enter a rating and plain review text (up to 2,000 characters)."
                }
            }
        }
        dialog.show()
    }

    private fun bindOrderData() {
        if (!args.imageUrl.isNullOrBlank()) {
            Glide.with(binding.ivProduct).load(args.imageUrl).placeholder(R.drawable.placeholder).into(binding.ivProduct)
        } else {
            binding.ivProduct.setImageResource(R.drawable.placeholder)
        }

        val fullTitle = buildString {
            append(args.title)
            if (args.description.isNotBlank()) {
                append(" (${args.description})")
            }
        }
        binding.tvProductTitle.text = fullTitle

        val orderIdDisplay = if (args.orderId.isNotBlank()) args.orderId.take(12).uppercase() else "12344544453"
        val formattedId = "Order #$orderIdDisplay"
        binding.tvOrderIdCard.text = formattedId
        binding.tvOrderIdBottom.text = formattedId

        val unitPrice = args.price.toDouble()
        val totalPrice = unitPrice * args.quantity
        binding.tvListingPrice.text = CurrencyFormator.formatInr(
            args.listingPrice.toDouble().takeIf { it > 0.0 } ?: totalPrice
        )
        binding.tvSpecialPrice.text = CurrencyFormator.formatInr(totalPrice)
        binding.tvTotalAmount.text = CurrencyFormator.formatInr(totalPrice)
        binding.tvPaymentMethod.text = when (args.paymentMethod.uppercase()) {
            "COD" -> "Cash on Delivery"
            "CARD" -> "Card"
            "UPI" -> "UPI"
            else -> args.paymentMethod.ifBlank { "Unavailable" }
        }
        if (args.paymentMethod.equals("COD", ignoreCase = true)) {
            binding.ivPaymentMethod.setImageResource(R.drawable.ic_payment_cod)
        } else if (args.paymentMethod.isBlank()) {
            binding.ivPaymentMethod.visibility = View.GONE
        }
        if (args.deliveryAddress.isNotBlank()) {
            binding.tvDeliveryAddress.text = args.deliveryAddress
        }
        if (args.recipientName.isNotBlank() || args.recipientPhone.isNotBlank()) {
            binding.tvUserContact.text = listOf(args.recipientName, args.recipientPhone)
                .filter { it.isNotBlank() }.joinToString("  ")
        }
    }

    private fun observeUserData() {
        viewLifecycleOwner.lifecycleScope.launch {
            viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                viewModel.uiState.collect { state ->
                    if (args.deliveryAddress.isNotBlank()) return@collect
                    state.selectedAddress?.let {
                        binding.tvDeliveryAddress.text = it.displayAddress
                        val phone = state.userPhone.ifBlank { it.mobile }
                        binding.tvUserContact.text = "${state.userName}  $phone"
                    } ?: run {
                        binding.tvDeliveryAddress.text = "Select Delivery Address"
                        binding.tvUserContact.text = "${state.userName}  ${state.userPhone}"
                    }
                }
            }
        }
    }

    private fun setupListeners() {
        val copyAction = View.OnClickListener {
            val clipboard = requireContext().getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val clip = ClipData.newPlainText("Order ID", args.orderId)
            clipboard.setPrimaryClip(clip)
            Toast.makeText(requireContext(), "Order ID copied to clipboard", Toast.LENGTH_SHORT).show()
        }

        binding.btnCopyOrderIdCard.setOnClickListener(copyAction)
        binding.btnCopyOrderIdBottom.setOnClickListener(copyAction)

        binding.btnTrackOrder.setOnClickListener {
            if (OrderFeatureAvailability.enabled) trackingViewModel.refresh(args.orderId)
            else com.google.android.material.dialog.MaterialAlertDialogBuilder(requireContext())
                .setTitle(R.string.coming_soon_title)
                .setMessage(R.string.order_tracking_coming_soon)
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }
        binding.btnRetryTracking.setOnClickListener { trackingViewModel.refresh(args.orderId) }
        binding.btnCancelOrder.setOnClickListener { confirmResolution("CANCEL_ORDER") }
        binding.btnRequestReturn.setOnClickListener { confirmResolution("REQUEST_RETURN") }
        binding.btnCheckResolution.setOnClickListener { trackingViewModel.reconcile(args.orderId) }

        binding.btnShopMore.setOnClickListener {
            findNavController().navigate(R.id.homeFragment)
        }

        binding.btnHelp.setOnClickListener {
            com.google.android.material.dialog.MaterialAlertDialogBuilder(requireContext())
                .setTitle(R.string.coming_soon_title)
                .setMessage(R.string.coming_soon_message)
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }
        
        if (args.deliveryAddress.isBlank()) {
            binding.tvDeliveryAddress.setOnClickListener { showDeliveryAddressDialog() }
            binding.tvUserContact.setOnClickListener { showUserDetailsDialog() }
        }
    }

    private fun showDeliveryAddressDialog() {
        val dialogBinding = DialogOrderDeliveryAddressBinding.inflate(layoutInflater)
        val dialog = AlertDialog.Builder(requireContext())
            .setView(dialogBinding.root)
            .create()
            
        dialog.window?.setBackgroundDrawableResource(android.R.color.transparent)
        
        val state = viewModel.uiState.value
        state.selectedAddress?.let {
            dialogBinding.tvUserName.text = it.userName
            dialogBinding.tvFullAddress.text = it.displayAddress
            dialogBinding.tvMobile.text = it.mobile.ifBlank { state.userPhone }
        }
        
        dialogBinding.ivClose.setOnClickListener { dialog.dismiss() }
        dialog.show()
    }

    private fun showUserDetailsDialog() {
        val dialogBinding = DialogOrderUserDetailsBinding.inflate(layoutInflater)
        val dialog = AlertDialog.Builder(requireContext())
            .setView(dialogBinding.root)
            .create()
            
        dialog.window?.setBackgroundDrawableResource(android.R.color.transparent)
        
        val state = viewModel.uiState.value
        dialogBinding.etName.setText(state.userName)
        val cleanPhone = state.userPhone.removePrefix("+91").filter(Char::isDigit).takeLast(10)
        dialogBinding.etPhone.setText(cleanPhone)

        val initialName = state.userName
        val initialPhone = cleanPhone

        fun validateInput() {
            val nameText = dialogBinding.etName.text.toString().trim()
            val phoneText = dialogBinding.etPhone.text.toString().trim()
            val isValid = (nameText != initialName || phoneText != initialPhone) && nameText.isNotBlank() && phoneText.length == 10
            dialogBinding.btnUpdate.isEnabled = isValid
            
            dialogBinding.btnUpdate.backgroundTintList = android.content.res.ColorStateList.valueOf(
                androidx.core.content.ContextCompat.getColor(
                    requireContext(),
                    if (isValid) R.color.colorAccent else R.color.textPlaceholder
                )
            )
        }

        dialogBinding.etName.addTextChangedListener { validateInput() }
        dialogBinding.etPhone.addTextChangedListener { validateInput() }
        validateInput()

        dialogBinding.btnUpdate.setOnClickListener {
            val newName = dialogBinding.etName.text.toString().trim()
            val newPhone = dialogBinding.etPhone.text.toString().trim()
            
            viewModel.updateUserDetails(newName, newPhone)
            
            binding.tvUserContact.text = "$newName  $newPhone"
            Toast.makeText(requireContext(), "User details updated", Toast.LENGTH_SHORT).show()
            dialog.dismiss()
        }

        dialogBinding.ivClose.setOnClickListener { dialog.dismiss() }
        dialog.show()
    }

    override fun onDestroyView() {
        super.onDestroyView()
        _binding = null
    }
}
