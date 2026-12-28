package com.example.trennex.viewmodel.order

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.trennex.repository.user.CustomerReviewRepository
import com.example.trennex.ui.profile.model.CustomerReviewContract
import com.example.trennex.ui.profile.model.CustomerReviewJournal
import com.example.trennex.ui.profile.model.PendingCustomerReview
import com.google.firebase.auth.FirebaseAuth
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class ReviewItemState(val itemId: String, val name: String, val eligible: Boolean = false,
    val status: String? = null, val pending: Boolean = false, val busy: Boolean = false,
    val notice: String? = null)

sealed interface CustomerReviewsState {
    data object Loading : CustomerReviewsState
    data class Ready(val items: List<ReviewItemState>) : CustomerReviewsState
    data object Unavailable : CustomerReviewsState
}

class CustomerReviewViewModel(application: Application) : AndroidViewModel(application) {
    private val repository = CustomerReviewRepository()
    private val journal = CustomerReviewJournal(application)
    private val _state = MutableStateFlow<CustomerReviewsState>(CustomerReviewsState.Loading)
    val state: StateFlow<CustomerReviewsState> = _state.asStateFlow()
    private var actorUid: String? = null
    private var orderId: String? = null
    private var loading: Job? = null
    private fun actor(): String = FirebaseAuth.getInstance().currentUser?.uid ?: error("Sign in")
    private fun update(itemId: String, transform: (ReviewItemState) -> ReviewItemState) {
        val ready = _state.value as? CustomerReviewsState.Ready ?: return
        _state.value = ready.copy(items = ready.items.map { if (it.itemId == itemId) transform(it) else it })
    }
    fun refresh(order: String) {
        loading?.cancel()
        val uid = FirebaseAuth.getInstance().currentUser?.uid
        actorUid = uid; orderId = order; _state.value = CustomerReviewsState.Loading
        if (uid == null) { _state.value = CustomerReviewsState.Unavailable; return }
        loading = viewModelScope.launch {
            try {
                val items = repository.items(order)
                val eligibilityByItem = repository.orderEligibility(order, items.map { it.id })
                val loaded = items.map { item ->
                    val pending = journal.read(uid, order, item.id)
                    if (pending != null) ReviewItemState(item.id, item.name,
                        pending = true, notice = "Outcome unconfirmed. Check trusted status.")
                    else {
                        val eligibility = eligibilityByItem.getValue(item.id)
                        ReviewItemState(item.id, item.name, eligible = eligibility.eligible,
                            status = eligibility.review?.moderationStatus,
                            notice = when (eligibility.reason) {
                                "ALREADY_REVIEWED" -> "Review submitted; ${eligibility.review?.moderationStatus?.lowercase()}."
                                "NOT_ELIGIBLE" -> "Review is not eligible for this purchase."
                                else -> null
                            })
                    }
                }
                if (actorUid == uid && orderId == order && actor() == uid)
                    _state.value = CustomerReviewsState.Ready(loaded)
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (actorUid == uid && orderId == order && FirebaseAuth.getInstance().currentUser?.uid == uid)
                    _state.value = CustomerReviewsState.Unavailable
            }
        }
    }
    fun submit(itemId: String, rating: Int, title: String, text: String) {
        val uid = try { actor() } catch (_: Exception) { return }
        val order = orderId ?: return
        val current = (_state.value as? CustomerReviewsState.Ready)?.items?.find { it.itemId == itemId }
            ?: return
        if (uid != actorUid || !current.eligible || current.pending || current.busy) return
        val content = try { CustomerReviewContract.content(rating, title, text) }
        catch (_: Exception) {
            update(itemId) { it.copy(notice = "Enter a rating and plain review text within the limits.") }
            return
        }
        val attempt = PendingCustomerReview(order, itemId,
            "op_${UUID.randomUUID().toString().replace("-", "")}")
        val stored = try { journal.write(uid, attempt) } catch (_: Exception) { false }
        if (!stored) {
            update(itemId) { it.copy(pending = true, notice = "Could not save review recovery. Check status.") }
            return
        }
        update(itemId) { it.copy(eligible = false, pending = true, busy = true,
            notice = "Submitting review…") }
        viewModelScope.launch {
            try {
                val result = repository.submit(mapOf("orderId" to order, "itemId" to itemId,
                    "operationId" to attempt.operationId, "rating" to rating,
                    "title" to content.first, "text" to content.second))
                CustomerReviewContract.committed(result, order, itemId)
                if (actor() != uid || actorUid != uid || orderId != order) return@launch
                check(journal.remove(uid, order, itemId))
                update(itemId) { it.copy(status = "PENDING", pending = false, busy = false,
                    notice = "Review submitted and awaiting moderation.") }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (FirebaseAuth.getInstance().currentUser?.uid == uid && actorUid == uid)
                    update(itemId) { it.copy(busy = false, pending = true,
                        notice = "Outcome unconfirmed. Check trusted status before another review.") }
            }
        }
    }
    fun reconcile(itemId: String) {
        val uid = try { actor() } catch (_: Exception) { return }
        val order = orderId ?: return
        val current = (_state.value as? CustomerReviewsState.Ready)?.items?.find { it.itemId == itemId }
            ?: return
        if (uid != actorUid || !current.pending || current.busy) return
        val attempt = try { journal.read(uid, order, itemId) } catch (_: Exception) { null }
        if (attempt == null) {
            update(itemId) { it.copy(notice = "Saved review request is unavailable. Contact support.") }
            return
        }
        update(itemId) { it.copy(busy = true, notice = "Checking trusted review status…") }
        viewModelScope.launch {
            try {
                val response = repository.reconcile(attempt.operationId) as? Map<*, *>
                    ?: error("Invalid review recovery")
                if (actor() != uid || actorUid != uid || orderId != order) return@launch
                when (response["outcome"]) {
                    "COMMITTED" -> {
                        CustomerReviewContract.committed(response["result"], order, itemId)
                        check(journal.remove(uid, order, itemId))
                        update(itemId) { it.copy(pending = false, busy = false, status = "PENDING",
                            notice = "Review submitted and awaiting moderation.") }
                    }
                    "UNCONFIRMED" -> update(itemId) { it.copy(busy = false,
                        notice = "Still unconfirmed. Keep this request and check later.") }
                    else -> error("Invalid review recovery")
                }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (FirebaseAuth.getInstance().currentUser?.uid == uid && actorUid == uid)
                    update(itemId) { it.copy(busy = false,
                        notice = "Trusted status unavailable. No new request was sent.") }
            }
        }
    }
}
