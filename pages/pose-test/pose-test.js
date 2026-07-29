// NOTE: 插件 appid 需要在 app.json 里替换为真实值（见 README），
// 且下面 recognizeFrame() 里的具体调用方法名/入参格式，
// 需要以你实际添加插件后在小程序后台看到的接口文档为准，这里只是常见形态的占位实现。
let bodyPosePlugin = null;
try {
  bodyPosePlugin = requirePlugin('bodyPose');
} catch (e) {
  console.warn('插件尚未正确配置 appid，requirePlugin 失败：', e);
}

const FRAME_SAMPLE_INTERVAL_MS = 300; // 抽帧间隔，可调整来测不同帧率下的表现

Page({
  data: {
    videoPath: '',
    testing: false,
    stats: {
      frameCount: 0,
      successCount: 0,
      failCount: 0,
      avgCost: 0,
      lastKeypointCount: 0
    },
    logs: []
  },

  _videoContext: null,
  _frameCanvasNode: null,
  _frameCanvasCtx: null,
  _drawCanvasNode: null,
  _drawCanvasCtx: null,
  _totalCostMs: 0,

  onReady() {
    this._videoContext = wx.createVideoContext('testVideo', this);
  },

  log(msg) {
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
    console.log(line);
    const logs = this.data.logs.concat(line);
    // 只保留最近 100 条，避免界面卡顿
    this.setData({ logs: logs.slice(-100) });
  },

  chooseVideo() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const file = res.tempFiles[0];
        this.setData({ videoPath: file.tempFilePath });
        this.log(`已选择视频，时长 ${file.duration}s，大小 ${(file.size / 1024).toFixed(1)}KB`);
      },
      fail: (err) => {
        this.log(`选择视频失败：${JSON.stringify(err)}`);
      }
    });
  },

  async initCanvases() {
    if (!this._frameCanvasNode) {
      const frameQuery = wx.createSelectorQuery().in(this);
      const drawQuery = wx.createSelectorQuery().in(this);

      const frameNode = await new Promise((resolve) => {
        frameQuery.select('#frameCanvas').fields({ node: true, size: true }).exec((res) => resolve(res[0]));
      });
      const drawNode = await new Promise((resolve) => {
        drawQuery.select('#drawCanvas').fields({ node: true, size: true }).exec((res) => resolve(res[0]));
      });

      this._frameCanvasNode = frameNode.node;
      this._frameCanvasCtx = this._frameCanvasNode.getContext('2d');
      this._frameCanvasNode.width = frameNode.width;
      this._frameCanvasNode.height = frameNode.height;

      this._drawCanvasNode = drawNode.node;
      this._drawCanvasCtx = this._drawCanvasNode.getContext('2d');
      this._drawCanvasNode.width = drawNode.width;
      this._drawCanvasNode.height = drawNode.height;
    }
  },

  async startTest() {
    if (!bodyPosePlugin) {
      this.log('错误：插件未加载成功，请先在 app.json 里配置正确的插件 appid（见 README）');
      wx.showToast({ title: '插件未配置，见README', icon: 'none' });
      return;
    }

    await this.initCanvases();

    this.setData({
      testing: true,
      stats: { frameCount: 0, successCount: 0, failCount: 0, avgCost: 0, lastKeypointCount: 0 },
      logs: []
    });
    this._totalCostMs = 0;

    this.log('开始逐帧识别测试');
    this._videoContext.seek(0);
    this._videoContext.play();

    this._sampleLoop();
  },

  _sampleLoop() {
    if (!this.data.testing) return;

    this._captureAndRecognizeFrame().finally(() => {
      if (this.data.testing) {
        setTimeout(() => this._sampleLoop(), FRAME_SAMPLE_INTERVAL_MS);
      }
    });
  },

  async _captureAndRecognizeFrame() {
    const ctx = this._frameCanvasCtx;
    const canvas = this._frameCanvasNode;
    if (!ctx || !canvas) return;

    try {
      // 把当前视频帧画到离屏 canvas 上，用于截取静态图像交给插件识别。
      // drawImage 对 video 的支持依赖基础库版本，如遇不支持，
      // 需改用 wx.createVideoContext 结合截帧 API 替代实现。
      ctx.drawImage('testVideo', 0, 0, canvas.width, canvas.height);

      const startTime = Date.now();
      const result = await this.recognizeFrame(canvas);
      const cost = Date.now() - startTime;

      const stats = this.data.stats;
      const frameCount = stats.frameCount + 1;
      let successCount = stats.successCount;
      let failCount = stats.failCount;
      let lastKeypointCount = stats.lastKeypointCount;

      if (result && result.keypoints && result.keypoints.length > 0) {
        successCount += 1;
        lastKeypointCount = result.keypoints.length;
        this._drawKeypoints(result.keypoints);
        this.log(`第${frameCount}帧 识别成功，关键点数=${result.keypoints.length}，耗时=${cost}ms`);
      } else {
        failCount += 1;
        this.log(`第${frameCount}帧 未识别到关键点，耗时=${cost}ms`);
      }

      this._totalCostMs += cost;
      this.setData({
        stats: {
          frameCount,
          successCount,
          failCount,
          avgCost: (this._totalCostMs / frameCount).toFixed(1),
          lastKeypointCount
        }
      });
    } catch (err) {
      this.log(`识别出错：${JSON.stringify(err)}`);
    }
  },

  // 适配层：把具体插件调用方式集中在这里，方便你根据实际接口文档调整
  recognizeFrame(canvasNode) {
    return new Promise((resolve, reject) => {
      // 下面这行是最常见的插件调用形态（传 canvas 节点或临时图片路径），
      // 请对照你在后台看到的插件文档确认方法名 detect/recognize 及入参格式是否一致。
      if (typeof bodyPosePlugin.detect === 'function') {
        bodyPosePlugin.detect({ canvas: canvasNode })
          .then(resolve)
          .catch(reject);
      } else {
        reject(new Error('插件未提供 detect 方法，请查看实际接口文档调整 recognizeFrame() 实现'));
      }
    });
  },

  _drawKeypoints(keypoints) {
    const ctx = this._drawCanvasCtx;
    const canvas = this._drawCanvasNode;
    if (!ctx || !canvas) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'red';
    keypoints.forEach((pt) => {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, 2 * Math.PI);
      ctx.fill();
    });
  },

  onUnload() {
    this.setData({ testing: false });
  }
});
