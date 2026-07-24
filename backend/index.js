require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const { generateImage, generateText } = require('./service');
const { errorLogger } = require('./utils/logger');
const rateLimiter = require('./utils/rateLimiter');

const app = express();

// Create logs directory if it doesn't exist
const logsDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir);
}

// Middlewares
app.use(express.json());
app.use(cors({ origin: process.env.FRONTEND_URL || 'http://127.0.0.1:5500' }));

// Rate limiting
app.use('/api/generate', rateLimiter(100, 60 * 60 * 1000)); // 100/hour
app.use('/api/generate-combined', rateLimiter(50, 60 * 60 * 1000)); // 50/hour

// Health check
app.get('/api/healthcheck', (req, res) => res.send('Backend is alive!'));

// Image generation only
app.post('/api/generate', async (req, res) => {
  try {
    const { prompt } = req.body;
    if (!prompt) throw new Error('Prompt is required');

    const imageUrl = await generateImage(prompt);
    res.json({ success: true, imageUrl });
  } catch (error) {
    errorLogger(error);
    res.status(500).json({
      success: false,
      error: 'Image generation failed',
      details: process.env.NODE_ENV === 'development' ? error.message : null
    });
  }
});

// Image + AI-written text, generated in parallel
app.post('/api/generate-combined', async (req, res) => {
  try {
    const { prompt, style = 'haiku' } = req.body;
    if (!prompt) throw new Error('Prompt is required');

    const [imageUrl, text] = await Promise.all([
      generateImage(prompt),
      generateText(`Create a ${style} about: ${prompt}`)
    ]);

    res.json({ success: true, imageUrl, text });
  } catch (error) {
    errorLogger(error);
    res.status(500).json({
      success: false,
      error: 'Combined generation failed',
      details: process.env.NODE_ENV === 'development' ? error.message : null
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
});
