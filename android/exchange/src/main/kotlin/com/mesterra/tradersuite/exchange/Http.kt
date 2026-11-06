package com.mesterra.tradersuite.exchange

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

data class HttpResponse(val status: Int, val body: String) {
    val isSuccess: Boolean get() = status in 200..299
}

/**
 * The only door to the network. Implementations answer every HTTP status with a response and
 * throw [ExchangeError.Network] when no response arrived.
 */
fun interface HttpTransport {
    suspend fun get(url: String, headers: Map<String, String>): HttpResponse
}

class OkHttpTransport(private val client: OkHttpClient) : HttpTransport {

    override suspend fun get(url: String, headers: Map<String, String>): HttpResponse {
        val request = Request.Builder().url(url).apply {
            headers.forEach { (name, value) -> header(name, value) }
        }.build()
        val call = client.newCall(request)
        return suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(ResumingCallback(continuation))
        }
    }

    private class ResumingCallback(
        private val continuation: CancellableContinuation<HttpResponse>,
    ) : Callback {
        override fun onFailure(call: Call, e: IOException) {
            continuation.resumeWithException(ExchangeError.Network(e.toString()))
        }

        // OkHttp runs callbacks on its own threads, so reading the body here stays off the main thread.
        override fun onResponse(call: Call, response: Response) {
            try {
                val result = response.use { HttpResponse(it.code, it.body.string()) }
                continuation.resume(result)
            } catch (e: IOException) {
                continuation.resumeWithException(ExchangeError.Network(e.toString()))
            }
        }
    }

    companion object {
        /**
         * One connection pool for the whole app. The timeouts match URLSession's 60 s: OkHttp's 10 s
         * default read timeout is too short for ISS, whose full bond list takes ~12 s to start.
         */
        val shared: OkHttpTransport by lazy {
            OkHttpTransport(
                OkHttpClient.Builder()
                    .connectTimeout(30, TimeUnit.SECONDS)
                    .readTimeout(60, TimeUnit.SECONDS)
                    .build(),
            )
        }
    }
}

internal suspend fun HttpTransport.get(url: String): HttpResponse = get(url, emptyMap())

internal fun HttpResponse.requireSuccess(): HttpResponse {
    if (!isSuccess) throw ExchangeError.Network("HTTP $status")
    return this
}

/**
 * GET that retries transient failures (no response, or 5xx) with a growing backoff, for the public
 * statistics services that hiccup. Any other status goes back to the caller to interpret.
 */
internal suspend fun HttpTransport.getRetrying(
    url: String,
    headers: Map<String, String>,
    attempts: Int,
    unavailable: String,
): HttpResponse {
    var lastError = ExchangeError.Network(unavailable)
    for (attempt in 0 until attempts) {
        if (attempt > 0) delay(attempt * 800L)
        try {
            val response = get(url, headers)
            if (response.status !in 500..599) return response
            lastError = ExchangeError.Network("HTTP ${response.status}")
        } catch (e: ExchangeError.Network) {
            lastError = e
        }
    }
    throw lastError
}

/** Builds a URL, percent-encoding the path and query values. */
internal fun buildUrl(base: String, path: String = "", query: List<Pair<String, String>> = emptyList()): String =
    base.toHttpUrl().newBuilder().apply {
        if (path.isNotEmpty()) addPathSegments(path)
        query.forEach { (name, value) -> addQueryParameter(name, value) }
    }.build().toString()

internal val ExchangeJson = Json { ignoreUnknownKeys = true }

/**
 * Decodes a body off the main thread: the largest documents (MOEX options board, a Cboe chain)
 * run to tens of megabytes of JSON.
 */
internal suspend inline fun <T> decodingOffMain(crossinline decode: () -> T): T =
    withContext(Dispatchers.Default) {
        try {
            decode()
        } catch (e: IllegalArgumentException) {
            // SerializationException is an IllegalArgumentException.
            throw ExchangeError.Decoding(e.toString())
        }
    }

/** A number for a display name: "2.5", not "2.50" or "1E+2". */
internal fun java.math.BigDecimal.plainText(): String = stripTrailingZeros().toPlainString()
