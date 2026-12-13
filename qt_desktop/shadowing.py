"""A single, disposable microphone take for the dictation dialog."""
from array import array

from PySide6.QtCore import QTemporaryDir, QTimer, QUrl
from PySide6.QtMultimedia import (QAudioFormat, QAudioSource, QAudioInput, QAudioOutput, QMediaCaptureSession, QMediaDevices,
                                  QMediaFormat, QMediaPlayer, QMediaRecorder)
from PySide6.QtWidgets import QProgressBar, QVBoxLayout, QWidget

from ui import button, label, toolbar


def peak_percent(data, sample_format):
    formats = {QAudioFormat.SampleFormat.UInt8: ("B", 128, 128), QAudioFormat.SampleFormat.Int16: ("h", 0, 32768),
               QAudioFormat.SampleFormat.Int32: ("i", 0, 2147483648), QAudioFormat.SampleFormat.Float: ("f", 0, 1)}
    if sample_format not in formats:
        return None
    code, zero, full = formats[sample_format]
    samples = array(code)
    samples.frombytes(data[:len(data) // samples.itemsize * samples.itemsize])
    return min(100, int(100 * max((abs(v - zero) for v in samples), default=0) / full))


class Shadowing(QWidget):
    def __init__(self, audio):
        super().__init__()
        self.audio = audio
        self.folder = None
        self.session = self.recorder = self.replay = None
        self.follow = None
        self.record = button("开始跟读", self.toggle)
        self.original = button("播放原声", self.play_original)
        self.mine = button("回放我的跟读", self.play_mine)
        self.alternate = button("原声 → 跟读", lambda: self.play_original(True))
        self.note = label("", "Muted")
        body = QVBoxLayout(self)
        body.setContentsMargins(0, 0, 0, 0)
        body.addLayout(toolbar(label("跟读对比", "Heading"), self.record, self.original, self.mine, self.alternate, None))
        body.addWidget(self.note)
        self.level = QProgressBar()
        self.level.setFormat("麦克风输入　%p%")
        self.level.setAccessibleName("麦克风输入")
        self.level.hide()
        body.addWidget(self.level)
        self.monitor = self.stream = None
        self.sample = QTimer(self, interval=80)
        self.sample.timeout.connect(self.sample_level)
        self.timer = QTimer(self, interval=25)
        self.timer.timeout.connect(self.check_end)
        self.limit = QTimer(self, singleShot=True, interval=180000)
        self.limit.timeout.connect(self.stop_recording)
        self.devices = QMediaDevices(self)
        self.devices.audioInputsChanged.connect(self.reset)
        self.audio.player.sourceChanged.connect(self.reset)
        self.audio.markers_changed.connect(self.reset)
        self.reset()

    def reset(self, *_):
        self.cleanup()
        available = bool(QMediaDevices.audioInputs())
        self.record.setEnabled(available)
        self.record.setText("开始跟读")
        self.mine.setEnabled(False)
        self.alternate.setEnabled(False)
        self.original.setEnabled(True)
        self.note.setText("用 A–B 圈定当前句。录音仅临时保存，最长 3 分钟。" if available
                          else "没有可用麦克风，仍可播放原声和听写。")

    def toggle(self):
        if self.recorder and self.recorder.recorderState() == QMediaRecorder.RecorderState.RecordingState:
            self.stop_recording()
            return
        if not self.audio.valid_interval():
            self.note.setText("先在原声中设置 A、B 两点。")
            return
        self.reset()
        self.audio.player.pause()
        try:
            self.folder = QTemporaryDir()
            if not self.folder.isValid():
                raise OSError("无法创建录音缓存")
            session = self.session = QMediaCaptureSession(self)
            session.setAudioInput(QAudioInput(session))
            recorder = self.recorder = QMediaRecorder(session)
            session.setRecorder(recorder)
            audio_format = QMediaFormat(QMediaFormat.FileFormat.Mpeg4Audio)
            audio_format.setAudioCodec(QMediaFormat.AudioCodec.AAC)
            recorder.setMediaFormat(audio_format)
            recorder.setOutputLocation(QUrl.fromLocalFile(self.folder.filePath("take.m4a")))
            recorder.recorderStateChanged.connect(self.state_changed)
            recorder.errorOccurred.connect(self.failed)
            self.record.setEnabled(False)
            self.original.setEnabled(False)
            recorder.record()
        except (RuntimeError, OSError):
            self.failed()

    def failed(self, *_):
        self.reset()
        self.note.setText("未能录音，请检查系统麦克风权限和音频设备。")

    def start_meter(self):
        # The recorder owns the take. A best-effort shared PCM tap never persists or plays samples.
        self.stop_meter()
        try:
            device = self.session.audioInput().device()
            if device.isNull():
                return
            self.monitor = QAudioSource(device, device.preferredFormat(), self)
            self.stream = self.monitor.start()
            if self.stream is None:
                self.stop_meter()
                return
            self.sample.start()
        except (RuntimeError, OSError):
            self.stop_meter()

    def sample_level(self):
        try:
            if not self.stream or not self.stream.isOpen():
                self.stop_meter()
                return
            data = bytes(self.stream.readAll())
            if data:
                value = peak_percent(data, self.monitor.format().sampleFormat())
                if value is None:
                    self.stop_meter()
                    return
                self.level.setValue(value)
                self.level.show()
        except (RuntimeError, OSError, ValueError):
            self.stop_meter()

    def stop_meter(self):
        self.sample.stop()
        self.level.hide()
        if self.monitor:
            self.monitor.stop()
            self.monitor.deleteLater()
        self.monitor = self.stream = None

    def stop_recording(self):
        self.stop_meter()
        if self.recorder:
            self.record.setEnabled(False)
            self.recorder.stop()

    def state_changed(self, state):
        if not self.recorder:
            return
        if state == QMediaRecorder.RecorderState.RecordingState:
            self.limit.start()
            self.start_meter()
            self.record.setText("停止录音")
            self.record.setEnabled(True)
            self.note.setText("正在跟读…")
        elif state == QMediaRecorder.RecorderState.StoppedState:
            self.stop_meter()
            self.limit.stop()
            self.session.setAudioInput(None)
            self.record.setText("开始跟读")
            self.record.setEnabled(True)
            self.original.setEnabled(True)
            if self.recorder.actualLocation().isEmpty() or self.recorder.duration() <= 0:
                self.note.setText("录音太短，请重试。")
                return
            self.mine.setEnabled(True)
            self.alternate.setEnabled(True)
            self.note.setText("录音已就绪，退出精听或更换区间时删除。")

    def stop_excerpt(self):
        if self.follow is not None:
            self.timer.stop()
            self.audio.player.pause()
            self.audio.loop.setChecked(self.was_looping)
            self.follow = None

    def play_original(self, follow=False):
        if not self.audio.valid_interval():
            self.note.setText("先在原声中设置 A、B 两点。")
            return
        self.stop_excerpt()
        if self.replay:
            self.replay.stop()
        self.follow = follow
        self.was_looping = self.audio.loop.isChecked()
        self.audio.loop.setChecked(False)
        self.audio.player.setPosition(self.audio.marker_a)
        self.audio.player.play()
        self.timer.start()

    def check_end(self):
        player = self.audio.player
        if self.follow is None:
            return
        if player.position() >= self.audio.marker_b or player.mediaStatus() == QMediaPlayer.MediaStatus.EndOfMedia:
            follow = self.follow
            self.stop_excerpt()
            if follow:
                self.play_mine()
        elif player.playbackState() == QMediaPlayer.PlaybackState.PausedState:
            self.stop_excerpt()

    def play_mine(self):
        self.stop_excerpt()
        self.audio.player.pause()
        if not self.replay:
            self.replay = QMediaPlayer(self)
            self.replay.setAudioOutput(QAudioOutput(self.replay))
            self.replay.errorOccurred.connect(lambda *_: self.note.setText("无法回放，请重新录制。"))
            self.replay.setSource(self.recorder.actualLocation())
        self.replay.setPosition(0)
        self.replay.play()

    def cleanup(self):
        self.stop_meter()
        self.stop_excerpt()
        self.limit.stop()
        if self.replay:
            self.replay.stop()
            self.replay.setSource(QUrl())
            self.replay.deleteLater()
            self.replay = None
        if self.recorder:
            self.recorder.blockSignals(True)
            self.recorder.stop()
            self.session.setAudioInput(None)
            self.session.setRecorder(None)
            self.session.deleteLater()
            self.session = self.recorder = None
        if self.folder:
            self.folder.remove()
            self.folder = None
