import { ipcRenderer } from "electron";

ipcRenderer.once("rtc", ({ ports: [port] }, { stun }) => {
  const peer = new RTCPeerConnection({ iceServers: stun ? [{ urls: stun }] : [] });
  let grace;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    clearTimeout(grace);
    peer.close();
    port.postMessage({ closed: true });
  };
  const timeout = setTimeout(close, 20000);
  peer.onconnectionstatechange = () => {
    clearTimeout(grace);
    if (peer.connectionState === "failed") close();
    if (peer.connectionState === "disconnected") grace = setTimeout(close, 1500);
  };
  peer.onicecandidate = ({ candidate }) => {
    if (candidate) port.postMessage({ signal: { candidate: candidate.toJSON() } });
  };
  let channel;
  peer.ondatachannel = event => {
    if (channel || event.channel.label !== "pi-v1") return close();
    channel = event.channel;
    channel.onclose = close;
    channel.onopen = () => {
      clearTimeout(timeout);
      port.postMessage({ open: true });
    };
    let parts = "";
    channel.onmessage = ({ data }) => {
      if (typeof data !== "string" || parts.length + data.length > 768 * 1024 || !/^[+.]/.test(data)) return close();
      parts += data.slice(1);
      if (data[0] === ".") {
        port.postMessage({ data: parts });
        parts = "";
      }
    };
  };
  let queue = Promise.resolve();
  port.onmessage = ({ data: { signal, data } }) => {
    queue = queue.then(async () => {
      if (signal?.description?.type === "offer") {
        await peer.setRemoteDescription(signal.description);
        await peer.setLocalDescription(await peer.createAnswer());
        port.postMessage({ signal: { description: peer.localDescription.toJSON() } });
      } else if (signal?.candidate) {
        await peer.addIceCandidate(signal.candidate);
      } else if (data) {
        if (channel.readyState !== "open" || channel.bufferedAmount > 8 * 1024 * 1024) return close();
        for (let i = 0; i < data.length; i += 16384) {
          channel.send((i + 16384 < data.length ? "+" : ".") + data.slice(i, i + 16384));
        }
      }
    }).catch(close);
  };
});
