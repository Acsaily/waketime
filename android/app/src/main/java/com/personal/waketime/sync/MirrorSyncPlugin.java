package com.personal.waketime.sync;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.util.Collection;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;

/** An app-private, authenticated outbox and standard HTTPS transport. No background service. */
@CapacitorPlugin(name = "MirrorSync")
public class MirrorSyncPlugin extends Plugin {
    private static final String KEY_ALIAS = "waketime-mirror-outbox-v1";
    private static final int IV_BYTES = 12;
    private static final int MAX_REPLY_BYTES = 128 * 1024;

    private AtomicFile stateFile() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "mirror-sync.v1"));
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (keys.containsAlias(KEY_ALIAS)) return (SecretKey) keys.getKey(KEY_ALIAS, null);
        if (!create) throw new IllegalStateException("Missing outbox key");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }

    private AtomicFile recoveryFile() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), "mirror-recovery-review.v1"));
    }

    private static final byte[] RECOVERY_AAD = "waketime:recovery-review:v1".getBytes(StandardCharsets.UTF_8);

    private String readEncrypted(AtomicFile file, byte[] aad) throws Exception {
        byte[] encrypted;
        try (FileInputStream input = file.openRead()) {
            encrypted = readAll(input, Integer.MAX_VALUE);
        } catch (FileNotFoundException e) {
            if (file.getBaseFile().exists() || new File(file.getBaseFile().getPath() + ".bak").exists()) throw e;
            return null;
        }
        if (encrypted.length < 1 + IV_BYTES + 16 || encrypted[0] != 1) throw new IllegalStateException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, encrypted, 1, IV_BYTES));
        if (aad != null) cipher.updateAAD(aad);
        return new String(cipher.doFinal(encrypted, 1 + IV_BYTES, encrypted.length - 1 - IV_BYTES), StandardCharsets.UTF_8);
    }

    private void writeEncrypted(AtomicFile file, String text, byte[] aad) throws Exception {
        FileOutputStream output = null;
        try {
            if (text == null) throw new IllegalArgumentException();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            if (aad != null) cipher.updateAAD(aad);
            byte[] iv = cipher.getIV();
            if (iv.length != IV_BYTES) throw new IllegalStateException();
            byte[] encrypted = cipher.doFinal(text.getBytes(StandardCharsets.UTF_8));
            output = file.startWrite();
            output.write(1);
            output.write(iv);
            output.write(encrypted);
            output.getFD().sync();
            file.finishWrite(output);
            output = null;
        } catch (Exception e) {
            if (output != null) file.failWrite(output);
            throw e;
        }
    }

    @PluginMethod
    public synchronized void loadState(PluginCall call) {
        try {
            String text = readEncrypted(stateFile(), null);
            JSObject result = new JSObject();
            result.put("text", text == null ? JSONObject.NULL : text);
            call.resolve(result);
        } catch (Exception e) { call.reject("同步状态无法安全读取"); }
    }

    @PluginMethod
    public synchronized void saveState(PluginCall call) {
        try {
            writeEncrypted(stateFile(), call.getString("text"), null);
            call.resolve();
        } catch (Exception e) { call.reject("同步状态无法保存"); }
    }

    @PluginMethod
    public synchronized void loadRecoveryReview(PluginCall call) {
        try {
            String marker = readEncrypted(recoveryFile(), RECOVERY_AAD);
            if (marker != null && !"required".equals(marker) && !"confirmed".equals(marker)) throw new IllegalStateException();
            JSObject result = new JSObject();
            result.put("required", "required".equals(marker));
            call.resolve(result);
        } catch (Exception e) { call.reject("恢复核对状态无法安全读取"); }
    }

    private void setRecoveryReview(PluginCall call, String marker) {
        try {
            AtomicFile file = recoveryFile();
            writeEncrypted(file, marker, RECOVERY_AAD);
            // AtomicFile.finishWrite does not report all rename failures. Never
            // acknowledge a transition until its committed value is readable.
            if (!marker.equals(readEncrypted(file, RECOVERY_AAD))) throw new IllegalStateException();
            call.resolve();
        } catch (Exception e) { call.reject("恢复核对状态无法安全保存"); }
    }

    @PluginMethod
    public synchronized void markRecoveryReview(PluginCall call) {
        setRecoveryReview(call, "required");
    }

    @PluginMethod
    public synchronized void clearRecoveryReview(PluginCall call) {
        setRecoveryReview(call, "confirmed");
    }

    private static byte[] readAll(InputStream stream, int maxBytes) throws Exception {
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = stream.read(buffer)) != -1) {
            if (count > maxBytes - result.size()) throw new IllegalStateException("Response too large");
            result.write(buffer, 0, count);
        }
        return result.toByteArray();
    }

    static URI httpsEndpoint(String origin, String path) throws Exception {
        URI uri = new URI(origin);
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                || uri.getRawQuery() != null || uri.getRawFragment() != null
                || !("".equals(uri.getRawPath()) || "/".equals(uri.getRawPath()))
                || uri.getPort() == 0 || uri.getPort() > 65535) throw new IllegalArgumentException();
        if (!("pair".equals(path) || "sync".equals(path) || "unpair".equals(path))) throw new IllegalArgumentException();
        return new URI("https", null, uri.getHost(), uri.getPort(), "/api/v1/" + path, null, null);
    }

    private static void applyPrivateTrust(HttpsURLConnection connection, String pem) throws Exception {
        CertificateFactory factory = CertificateFactory.getInstance("X.509");
        Collection<? extends Certificate> anchors = factory.generateCertificates(new ByteArrayInputStream(pem.getBytes(StandardCharsets.UTF_8)));
        if (anchors.isEmpty()) throw new IllegalArgumentException();
        KeyStore trust = KeyStore.getInstance(KeyStore.getDefaultType());
        trust.load(null);
        int i = 0;
        for (Certificate anchor : anchors) trust.setCertificateEntry("pairing-ca-" + i++, anchor);
        TrustManagerFactory managers = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        managers.init(trust);
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, managers.getTrustManagers(), null);
        connection.setSSLSocketFactory(tls.getSocketFactory());
        // Keep HttpsURLConnection's built-in hostname verification (including IP SAN).
    }

    @PluginMethod
    public void request(PluginCall call) {
        // Capacitor's plugin thread must stay available for timer actions while TLS waits.
        Thread worker = new Thread(() -> performRequest(call), "WaketimeMirrorHttps");
        worker.start();
    }

    private synchronized void performRequest(PluginCall call) {
        HttpsURLConnection connection = null;
        try {
            String path = call.getString("path");
            String token = call.getString("token");
            String body = call.getString("body");
            if ("pair".equals(path) ? token != null || body == null : token == null || token.isEmpty()) throw new IllegalArgumentException();
            if ("unpair".equals(path) && body == null) throw new IllegalArgumentException();
            URI endpoint = httpsEndpoint(call.getString("url"), path);
            connection = (HttpsURLConnection) endpoint.toURL().openConnection();
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(15000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            String pem = call.getString("certificatePem");
            if (pem != null) applyPrivateTrust(connection, pem);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json");
            if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
            connection.setRequestMethod(body == null ? "GET" : "POST");
            if (body != null) {
                byte[] payload = body.getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(payload.length);
                try (java.io.OutputStream out = connection.getOutputStream()) { out.write(payload); }
            }
            int status = connection.getResponseCode();
            JSObject result = new JSObject();
            result.put("status", status);
            // No server-controlled error text is surfaced to the UI or logs.
            if (status >= 200 && status < 300) {
                try (InputStream stream = connection.getInputStream()) {
                    byte[] raw = readAll(stream, MAX_REPLY_BYTES);
                    if (raw.length == 0) result.put("body", new JSONObject());
                    else result.put("body", new JSONTokener(new String(raw, StandardCharsets.UTF_8)).nextValue());
                }
            } else result.put("body", JSONObject.NULL);
            call.resolve(result);
        } catch (Exception e) { call.reject("HTTPS 连接或回执失败"); }
        finally { if (connection != null) connection.disconnect(); }
    }
}
