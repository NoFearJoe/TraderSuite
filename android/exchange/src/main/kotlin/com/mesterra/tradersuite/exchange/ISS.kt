package com.mesterra.tradersuite.exchange

import java.math.BigDecimal
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * One cell in an ISS `data` row. ISS mixes strings, numbers and nulls. Numbers keep their exact
 * JSON text as [BigDecimal], so money never passes through a Double.
 */
@Serializable(with = ISSValueSerializer::class)
internal sealed interface ISSValue {
    data class Text(val value: String) : ISSValue
    data class Numeric(val value: BigDecimal) : ISSValue
    data class Bool(val value: Boolean) : ISSValue
    data object Null : ISSValue

    val stringValue: String? get() = (this as? Text)?.value

    /** Numeric value, also parsing numbers that ISS returned as strings. */
    val decimalValue: BigDecimal?
        get() = when (this) {
            is Numeric -> value
            is Text -> value.toBigDecimalOrNull()
            else -> null
        }
}

internal object ISSValueSerializer : KSerializer<ISSValue> {
    override val descriptor: SerialDescriptor = PrimitiveSerialDescriptor("ISSValue", PrimitiveKind.STRING)

    override fun deserialize(decoder: Decoder): ISSValue {
        val json = decoder as? JsonDecoder ?: throw SerializationException("ISSValue decodes from JSON only")
        val element = json.decodeJsonElement()
        if (element === JsonNull || element !is JsonPrimitive) return ISSValue.Null
        if (element.isString) return ISSValue.Text(element.content)
        element.content.toBigDecimalOrNull()?.let { return ISSValue.Numeric(it) }
        return element.booleanOrNull?.let { ISSValue.Bool(it) } ?: ISSValue.Null
    }

    override fun serialize(encoder: Encoder, value: ISSValue): Unit =
        throw SerializationException("ISSValue is decode-only")
}

/** A single ISS response block (e.g. "securities", "marketdata"). */
@Serializable
internal data class ISSBlock(val columns: List<String>, val data: List<List<ISSValue>>) {
    /** Shared by the rows: the options board has ~36k of them, a map per row would be wasteful. */
    private val columnIndex: Map<String, Int> by lazy {
        columns.withIndex().associate { (index, name) -> name to index }
    }

    fun rows(): List<ISSRow> = data.map { ISSRow(columnIndex, it) }
}

internal class ISSRow(private val columnIndex: Map<String, Int>, private val cells: List<ISSValue>) {
    operator fun get(column: String): ISSValue? = columnIndex[column]?.let(cells::getOrNull)

    fun nonNullCells(): Map<String, ISSValue> = buildMap {
        for ((name, index) in columnIndex) {
            val cell = cells.getOrNull(index)
            if (cell != null && cell !== ISSValue.Null) put(name, cell)
        }
    }
}

/** Top-level ISS response: a dictionary of named blocks. */
internal typealias ISSDocument = Map<String, ISSBlock>

internal fun parseISSDocument(json: String): ISSDocument = ExchangeJson.decodeFromString(json)

/** Thin client over the MOEX ISS HTTP API (`iss.moex.com/iss/`). */
class ISSClient(private val transport: HttpTransport = OkHttpTransport.shared) {

    /** Fetches and decodes an ISS document for [path] (relative to the ISS base). */
    internal suspend fun fetchDocument(path: String, query: List<Pair<String, String>>): ISSDocument {
        val body = transport.get(buildUrl(BASE_URL, path, query)).requireSuccess().body
        return decodingOffMain { parseISSDocument(body) }
    }

    private companion object {
        const val BASE_URL = "https://iss.moex.com/iss/"
    }
}
