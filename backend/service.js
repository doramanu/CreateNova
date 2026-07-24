const OpenAI = require('openai');
const { errorLogger } = require('./utils/logger');

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  timeout: 30000 // 30 seconds timeout
});

module.exports.generateText = async (prompt) => {
  try {
    const completion = await openai.chat.completions.create({
      model: "gpt-3.5-turbo",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.7,
    });
    return completion.choices[0].message.content;
  } catch (error) {
    errorLogger(error);
    throw new Error("Failed to generate text");
  }
};

// Add this to your existing imageGenerator.js
module.exports.generateImage = async (prompt) => {
  try {
    const response = await openai.images.generate({
      model: "dall-e-3",
      prompt,
      n: 1,
      size: "1024x1024",
    });
    return response.data[0].url;
  } catch (error) {
    errorLogger(error);
    throw new Error("Failed to generate image");
  }
};