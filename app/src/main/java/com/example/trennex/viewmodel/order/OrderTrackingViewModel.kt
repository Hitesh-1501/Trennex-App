package com.example.trennex.viewmodel.order

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.trennex.repository.user.UserRepository
import com.example.trennex.ui.profile.model.OrderTracking
import com.example.trennex.ui.profile.model.OrderResolutionJournal
import com.example.trennex.ui.profile.model.PendingOrderResolution
import com.google.firebase.auth.FirebaseAuth
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface TrackingState {
    data object Loading : TrackingState
    data class Ready(val tracking: OrderTracking) : TrackingState
    data object Error : TrackingState
}

data class ResolutionState(val busy: Boolean = false, val pending: Boolean = false,
    val notice: String? = null)

class OrderTrackingViewModel(application: Application) : AndroidViewModel(application) {
    private val repository = UserRepository()
    private val journal = OrderResolutionJournal(application)
    private val _state = MutableStateFlow<TrackingState>(TrackingState.Loading)
    val state: StateFlow<TrackingState> = _state.asStateFlow()
    private val _resolution = MutableStateFlow(ResolutionState())
    val resolution: StateFlow<ResolutionState> = _resolution.asStateFlow()
    private var request: Job? = null
    private var actorUid: String? = null

    private fun actor(): String = FirebaseAuth.getInstance().currentUser?.uid
        ?: error("Sign in to manage this order")

    fun submit(orderId: String, action: String, reasonCode: String) {
        if (_resolution.value.busy || _resolution.value.pending) return
        val current = _state.value as? TrackingState.Ready ?: return
        if (action !in current.tracking.allowedResolutionActions) return
        val uid = try { actor() } catch (_: Exception) {
            _resolution.value = ResolutionState(notice = "Sign in before changing this order.")
            return
        }
        if (uid != actorUid) return
        val pending = PendingOrderResolution(orderId, action, reasonCode,
            current.tracking.revision, "op_${UUID.randomUUID().toString().replace("-", "")}")
        try {
            if (!journal.write(uid, pending)) error("Unable to save operation for recovery")
        } catch (_: Exception) {
            _resolution.value = ResolutionState(notice = "Could not save the request. No change was submitted.")
            return
        }
        _resolution.value = ResolutionState(busy = true, pending = true,
            notice = "Checking the trusted outcome…")
        viewModelScope.launch {
            try {
                val response = repository.resolveCustomerOrder(pending.payload())
                verifyCommitted(response, pending)
                if (actor() != uid) return@launch
                if (!journal.remove(uid, orderId)) error("Could not clear pending operation")
                _resolution.value = ResolutionState(notice = "Order change confirmed. Refreshing…")
                refresh(orderId)
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (FirebaseAuth.getInstance().currentUser?.uid == uid)
                    _resolution.value = ResolutionState(pending = true,
                        notice = "Outcome unconfirmed. Check trusted status before another action.")
            }
        }
    }

    fun reconcile(orderId: String) {
        if (_resolution.value.busy) return
        val uid = try { actor() } catch (_: Exception) { return }
        val pending = try { journal.read(uid, orderId) } catch (_: Exception) {
            _resolution.value = ResolutionState(pending = true,
                notice = "Saved operation is invalid. Contact support before another action.")
            return
        } ?: return
        _resolution.value = ResolutionState(busy = true, pending = true,
            notice = "Checking trusted operation status…")
        viewModelScope.launch {
            try {
                val response = repository.reconcileCustomerOrder(pending.operationId)
                if (actor() != uid) return@launch
                val result = response["result"] as? Map<*, *> ?: error("Invalid recovery response")
                when (result["state"]) {
                    "COMMITTED" -> {
                        verifyCommitted(mapOf("schemaVersion" to response["schemaVersion"],
                            "result" to result["result"]), pending)
                        if (!journal.remove(uid, orderId)) error("Could not clear pending operation")
                        _resolution.value = ResolutionState(notice = "Order change confirmed. Refreshing…")
                        refresh(orderId)
                    }
                    "UNCONFIRMED" -> _resolution.value = ResolutionState(pending = true,
                        notice = "Still unconfirmed. Keep this request and try status again later.")
                    else -> error("Invalid recovery response")
                }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (FirebaseAuth.getInstance().currentUser?.uid == uid)
                    _resolution.value = ResolutionState(pending = true,
                        notice = "Trusted status unavailable. No new request was sent.")
            }
        }
    }

    private fun verifyCommitted(response: Map<*, *>, pending: PendingOrderResolution) {
        require(response["schemaVersion"] == 1 || response["schemaVersion"] == 1L)
        val result = response["result"] as? Map<*, *> ?: error("Invalid operation result")
        require(result["orderId"] == pending.orderId
            && (result["revision"] as? Number)?.toLong() == pending.expectedRevision + 1
            && result["status"] == (if (pending.action == "CANCEL_ORDER") "CANCELLED" else "DELIVERED")
            && result["returnState"] == (if (pending.action == "REQUEST_RETURN") "REQUESTED" else null)
            && (result["eventId"] as? String)?.matches(Regex("evt_[a-f0-9]{32}")) == true)
    }

    fun refresh(orderId: String) {
        request?.cancel()
        _state.value = TrackingState.Loading
        val uid = FirebaseAuth.getInstance().currentUser?.uid
        if (uid != actorUid) {
            actorUid = uid
            _resolution.value = ResolutionState()
        }
        if (uid != null && !_resolution.value.busy) {
            _resolution.value = try {
                if (journal.read(uid, orderId) != null) ResolutionState(pending = true,
                    notice = "A saved operation needs a trusted status check.")
                else ResolutionState()
            } catch (_: Exception) {
                ResolutionState(pending = true, notice = "Saved operation is invalid. Contact support.")
            }
        }
        request = viewModelScope.launch {
            try {
                val loaded = repository.getOrderTracking(orderId)
                if (FirebaseAuth.getInstance().currentUser?.uid == uid && actorUid == uid)
                    _state.value = TrackingState.Ready(loaded)
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (FirebaseAuth.getInstance().currentUser?.uid == uid && actorUid == uid)
                    _state.value = TrackingState.Error
            }
        }
    }
}
