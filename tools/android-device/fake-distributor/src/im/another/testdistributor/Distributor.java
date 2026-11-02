package im.another.testdistributor;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Base64;
import android.util.Log;

/**
 * A UnifiedPush distributor for the device lane, in the protocol's broadcast
 * form (what the connector 3.x sends and takes, its ConstantsKt): REGISTER
 * gets NEW_ENDPOINT back with https://push.invalid/<token>; UNREGISTER gets
 * UNREGISTERED; PUSH (the lane's adb broadcast: `b64`, and `token` or the
 * last registration's) becomes MESSAGE with the bytes; PING only wakes it
 * (the lane's first broadcast, which takes a fresh install out of the
 * stopped state). Every step is logged
 * under the tag "fakedist", which the lane reads.
 */
public class Distributor extends BroadcastReceiver {
    static final String TAG = "fakedist";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        SharedPreferences prefs = context.getSharedPreferences("regs", Context.MODE_PRIVATE);
        if ("org.unifiedpush.android.distributor.REGISTER".equals(action)) {
            String token = intent.getStringExtra("token");
            String app = intent.getStringExtra("application");
            PendingIntent pi = intent.getParcelableExtra("pi");
            if (pi != null) app = pi.getCreatorPackage();
            if (token == null || app == null) {
                Log.w(TAG, "register without token or application");
                return;
            }
            prefs.edit().putString("token", token).putString("app", app).putString("app." + token, app).commit();
            Intent out = new Intent("org.unifiedpush.android.connector.NEW_ENDPOINT")
                .setPackage(app)
                .putExtra("token", token)
                .putExtra("endpoint", "https://push.invalid/" + token);
            context.sendBroadcast(out);
            Log.i(TAG, "registered " + app + " token " + token);
        } else if ("org.unifiedpush.android.distributor.UNREGISTER".equals(action)) {
            String token = intent.getStringExtra("token");
            String app = token == null ? null : prefs.getString("app." + token, null);
            if (app != null) context.sendBroadcast(new Intent("org.unifiedpush.android.connector.UNREGISTERED").setPackage(app).putExtra("token", token));
            Log.i(TAG, "unregistered " + app + " token " + token);
        } else if ("org.unifiedpush.android.distributor.MESSAGE_ACK".equals(action)) {
            Log.i(TAG, "ack " + intent.getStringExtra("id"));
        } else if ("im.another.testdistributor.PING".equals(action)) {
            Log.i(TAG, "awake");
        } else if ("im.another.testdistributor.PUSH".equals(action)) {
            String token = intent.getStringExtra("token");
            if (token == null) token = prefs.getString("token", null);
            String app = token == null ? null : prefs.getString("app." + token, null);
            String b64 = intent.getStringExtra("b64");
            if (app == null || b64 == null) {
                Log.w(TAG, "push with no registration or no b64");
                return;
            }
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            String id = "lane-" + System.currentTimeMillis();
            Intent out = new Intent("org.unifiedpush.android.connector.MESSAGE")
                .setPackage(app)
                .putExtra("token", token)
                .putExtra("bytesMessage", bytes)
                .putExtra("id", id)
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
            context.sendBroadcast(out);
            Log.i(TAG, "pushed " + bytes.length + " bytes to " + app + " id " + id);
        }
    }
}
